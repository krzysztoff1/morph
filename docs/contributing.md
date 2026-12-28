# How Morph works

For contributors. Back to the [README](../README.md).

```sh
bun install
bun test                 # compiler, patches, routes, recipes, rules, rights
bun run check            # types
bun run test:page        # the page in a real browser, with a stand-in for the model (once: bunx playwright install chromium-headless-shell)
bin/restart              # a dev server on PORT (default 4800)
bun run sample:meteorites  # sample/meteorites-demo.duckdb (one small download)
bun run data             # optional: data/f1.duckdb for a local Formula 1 board, about 30 minutes. OpenF1 data is
                         # CC BY-NC-SA 4.0 (non-commercial), so it is not in this repository: do not commit it
bun run sample:saas      # sample/saas-demo.duckdb (seeded, no download)
```

- **Schema notes and traps** (`src/introspect.ts`, `src/profile.ts`): tables, types, ranges and examples
  come from the data; deterministic SQL marks columns whose plain sum or count would mislead (⚠ lines).
- **Queries** (`src/db.ts`): DuckDB read-only, no file or network access, one SELECT per call, 8 s limit.
- **Program** (`src/prompt.md`): Markdown + JSX + JavaScript in named cells. The same file is the skill's
  reference, in two parts (`skill/build.ts`).
- **Streaming compiler and patches** (`src/compiler.ts`, `src/document.ts`): every prefix of the output
  compiles; `@replace` / `@insert` / `@remove` change only their cells, so the others keep their state.
- **Sandbox and renderer** (`web/sandbox-runtime.js`, `web/render.js`): the program runs in an iframe with
  no network and returns a data-only tree; the host draws it (ECharts, race replay, track map, globe).
- **Formats** (`web/format.js`, `web/formats.js`): the host writes `money` or `time` itself. A format function of the
  program stays in the sandbox: the host sends the numbers of a chart and draws the texts that come back.
- **The look at the drawn page** (`web/drawn.js`, `cli/shot.ts`): what is cut, hidden or without a name after the board
  has drawn. `/api/health` keeps it per version. The parts on charts are tested with ECharts on the server; the parts on
  text need a browser (`morph shot`).
- **New files** (`src/append.ts`, `src/like.ts`): append without repeated rows, and the rules, views and lookup tables of
  one board on the data of another.
- **Engines** (`src/engine/`): headless Claude Code (`claude.ts`, with the rights mode) or the OpenAI API.
- **Audit and rules** (`src/audit.ts`, `src/rules.ts`): a second model call checks that each block measures
  what its title says; your corrections are saved per board and go into every later call.
- **Recipes** (`src/recipes.ts`): saved commands on a timer, approved once by hash of command, folder and mode.
- **Alerts** (`src/alerts.ts`, `src/notify.ts`): one SELECT and a limit, checked when the data changes; notices on
  the desktop and in the page.
- **Export** (`/api/export`, `web/export.js`): one HTML file with the renderer, the program and its data.
- `http://127.0.0.1:4800/redteam` (in a checkout only) runs hostile programs and SQL against the sandbox.
