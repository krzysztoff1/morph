# Commands and settings

Back to the [README](../README.md).

## Commands

```
morph                         first run (setup): home, skill, server, next steps
morph doctor                  check Bun, Claude Code, the engine, the port and the skill
morph demo [saas|meteorites] [--no-ai]  a sample board
morph boards                  boards, their tables and programs
morph board new <name> --from <file>
morph schema <board>          tables, columns, ranges, examples, data traps
morph query <board> "<sql>"   one read-only query (--name <n> saves it for the board)
morph board write|patch <board> [file]
morph data add <board> <file|postgres://…> [table]
morph data push <board> <table> <file>
morph recipe add|list|run|remove|approve <board> …
morph alert add|list|remove|test <board> …
morph open <board>            show the board in the browser
morph config list|get|set|unset
morph skill install [--dir <skills dir>]
morph help [--agent]
morph stop
```

Without an install, put `bunx @krzysztoff1/morph` in place of `morph`.

## Configuration

`morph config set <key> <value>` saves a setting in `~/.morph/config.json`. An environment variable always
wins over the file. Restart the server after a change (`morph stop`).

| key | variable | values |
| --- | --- | --- |
| engine | `MORPH_ENGINE` | `claude` (headless Claude Code) or `api` (OpenAI) |
| rights | `MORPH_CLAUDE_RIGHTS` | `tools` (default) or `full` |
| model | `MORPH_CLAUDE_MODEL` | a Claude model name (default: Claude Code's own) |
| effort | `MORPH_CLAUDE_EFFORT` | `low` (default), `medium`, `high`, `xhigh`, `max` |
| port | `PORT` | default 4800 |
| notify | `MORPH_NOTIFY` | `on` (default) or `off`: desktop notices |
| start | `MORPH_START` | a file dropped in the page: `ask` (default, choose a goal first) or `now` (write the board at once) |

Other variables: `MORPH_HOME` (default `~/.morph`), `MORPH_SKILLS_DIR` (where `setup` puts the skill;
default `~/.claude/skills`), `OPENAI_API_KEY=<your key>` for the `api` engine,
`MORPH_MODEL` and `MORPH_EFFORT` for the OpenAI model.

## Alerts

```sh
morph alert add shop "Refund rate, %" --above 5 "select 100.0 * count(*) filter (where refunded) / count(*) from orders"
```

You get one desktop notice when the number crosses the limit, and one when it is back. The query runs each time
the board's data changes (a push, a file, a recipe), not on a clock. A recipe that starts to fail and a data
check that starts to fail give a notice with no alert. The server must be running. `morph alert test <board>`
sends a test notice; `morph config set notify off` turns the desktop notices off.

## Data checks

- **Traps in the data.** When data arrives, fixed SQL looks for about 20 kinds: mixed currencies, numbers kept as
  text, exact copies of rows, test and cancelled rows, a list price next to a paid price, a level that must not
  be added up, a last month that is not over. No model, no guess: each note says what was measured.
- **Rules for each block.** The SQL behind each block is tested against those facts. A clear error goes back to
  the model at once; the rest marks the block.
- **Title check.** When the page is open after a change, a second model call asks whether each block measures
  what its title says, and shows both numbers when two definitions differ.

The checks find known patterns. They do not prove that a number is right.

## Data sources

- **Files:** CSV, TSV, JSON, Parquet, SQLite, DuckDB.
- **Postgres:** `morph data add <board> "$DATABASE_URL" [table]` copies the tables once, read-only. The URL is not saved;
  the board keeps only the server and database name.
- **APIs and everything else:** push rows with `morph data push <board> <table> rows.json`, and save the command as a
  recipe to refresh them on a timer. For a fresh Postgres table:
  `morph recipe add <board> orders --every 1h --format csv -- psql --csv -c "select …"`.

## Requirements

- Bun 1.2 or newer (tested on 1.3). Morph does not run on Node: it uses Bun's server and bundler.
- For the model: Claude Code, logged in (tested with 2.1.353; tools-only mode needs its `--restricted` flag), or an
  OpenAI API key. The demo with `--no-ai` and all commands except board writing work without one.

## Sample boards

`morph demo` lets Claude write the board; `--no-ai` uses a ready-made one. `morph demo meteorites` is
the data of the film: 32,036 meteorites with a known place and year, up to 2013.

The server runs at http://127.0.0.1:4800. `morph stop` stops it; any other command starts it again.
