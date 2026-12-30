# Morph

**Ask a question about your data. Get a live dashboard. Point at any part of it to change it.**

[![A Morph board about meteorites. One question builds it, and two more questions each change one block.](docs/morph.webp)](docs/morph.mp4)

*36 seconds, three questions, 32,036 meteorites. [Watch it with sound](docs/morph.mp4). The waits for the model are
sped up, with the speed on screen. Data: NASA and The Meteoritical Society, up to 2013.*

Morph runs on your own computer, and Claude writes the dashboard. We call it a board. A board is made of blocks:
charts, tables, maps, key numbers. Point at a block, press `/` and say what you want. Only that block changes.

## Start

You need [Bun](https://bun.sh) 1.2 or newer and [Claude Code](https://claude.com/claude-code). In Claude Code, name
your file and say:

> Create a dashboard from sales.csv using morph (`bunx @krzysztoff1/morph`)

The first board takes about one to two minutes. Changes are faster.

**Prefer the browser?** Run `bunx @krzysztoff1/morph`, open http://127.0.0.1:4800 and drop your file there, as in the
video.

**No data ready?** Try the sample board. It needs no model:

```sh
bunx @krzysztoff1/morph demo --no-ai
```

**Using it often?** `bunx @krzysztoff1/morph setup` installs the Claude Code skill. After that, "create a dashboard
using morph" is enough. If something does not work, run `bunx @krzysztoff1/morph doctor`.

## What you can do

[![A grid of Morph blocks. Sentences such as "Count them by year", "as bars" and "add a magnitude slider" are typed into single blocks, and only those blocks change.](docs/blocks.webp)](docs/blocks.mp4)

*Each sentence changes one block, and the others keep going. This is an animation in the style of Morph, not a screen
recording: the model needs seconds to a minute for each change. [Watch it at 60 fps](docs/blocks.mp4). The numbers are
real: NASA and The Meteoritical Society, USGS, Launch Library 2 (The Space Devs) and
[f1db](https://github.com/f1db/f1db) (CC BY 4.0).*

- **Change one block.** Say "show this by week" or "top 5 only". The other blocks keep their state, so a filter stays
  set and a replay keeps playing.
- **Bring any data file.** Morph reads CSV, TSV, JSON, Parquet, SQLite and DuckDB by itself. For anything else, such as
  an Excel report, a log or a saved web page, Claude writes a small reader that turns the file into tables. The reader is
  kept, so the next file with the same name and layout needs no model. A photo or a scan has no table to read, and Morph
  says so. It can also copy tables from Postgres, and Claude can push in rows from an API.
- **Keep it fresh.** Save the command that fetched the rows as a recipe. Once you approve it, the table refreshes on a
  timer, with no model call.
- **Get told when a number moves.** Set a limit, and a desktop notice appears when the number crosses it.
- **See what a reader sees.** After each change, an open page reports cut labels, bars with no name and hidden captions,
  and Claude can take pictures of the board to check its own work.
- **Send it to someone.** Export makes one HTML file that works offline. The file holds the rows behind every saved
  query, so check them before you send it.

## When the data changes

New rows do not need a new dashboard. Morph runs the same queries again and the board updates, with no model call.
Morph works on its own copy of your file, so ask Claude to load the new file, or let a recipe fetch the rows. The next
month of an export can go into the same table: Morph skips the rows that are there already. Or start a new board from
it that keeps last month's rules, views and category tables. Recipes
and alerts work only while the Morph server is running.

New rows can also bring new problems. Say your shop's orders were all in euros, and this month some are in Polish
zloty. A plain total is now wrong. Morph looks for about 20 patterns like this one, such as mixed currencies, repeated
rows and test orders. When a new problem appears, it marks the block and sends you a notice.

These checks find known patterns. They do not prove that a number is right. They also do not make Claude's first answer
better: in [our benchmark](bench/README.md), Claude Code did as well without Morph. The difference comes later, when the
data changes.

## Is my data safe?

- **Your data stays in a file on your disk.** The server listens on 127.0.0.1 only. There is no account and no telemetry.
- **The model sees part of it.** Your request, the board's program, column names, example values and the query results
  that the model reads go to Anthropic through your Claude Code login. So does a sample of a file that Morph cannot read
  by itself. If you choose the OpenAI engine, they go to OpenAI.
- **Boards are locked in.** A board runs in a sandbox with no network, and its SQL is read-only.
- **Your own Claude Code session keeps its rights.** Morph does not limit it. Changes that you ask for in the Morph page
  run with Morph's read-only tools by default.
- **Recipes wait for you.** A recipe is a shell command that runs with your rights, so it runs only after you approve it.

[Safety](docs/safety.md) has the full list, with the known limits.

## Good to know

- Morph is for one person on one computer. To share a board, export it.
- It is tested on macOS with Apple silicon. Linux should work but is untested. Windows is not supported.
- A saved query keeps at most 40,000 rows and runs for at most 8 seconds. For large files, aggregate in SQL.
- A Postgres import is a copy, not a live connection. Use a recipe to refresh it.
- No Claude Code? Morph can use an OpenAI API key instead.

## More

- [Commands and settings](docs/reference.md), with alerts and data checks
- [Safety](docs/safety.md)
- [How Morph works](docs/contributing.md), for contributors

## Security

Found a way out of the sandbox, or another security problem? Please report it in private: see [SECURITY.md](SECURITY.md).

## Credits and licence

The meteorites sample is "Meteorite Landings" from The Meteoritical Society, by way of
[NASA's open data](https://catalog.data.gov/dataset/meteorite-landings) and
[tidytuesday](https://github.com/rfordatascience/tidytuesday/tree/main/data/2019/2019-06-11), up to 2013. The other
sample is invented. NASA and The Meteoritical Society do not endorse Morph, and the MIT licence covers the code, not
this data.

MIT. See [LICENSE](LICENSE).
