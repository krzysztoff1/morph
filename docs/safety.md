# Safety

What Morph can reach, what it refuses, and what leaves your computer. Back to the [README](../README.md).

**The server.** It listens on 127.0.0.1 only. Every API call needs a token. The person's token changes at
each start; the page gets it in its HTML, the command line from `~/.morph/server.json` (mode 0600).
Requests with another Host or Origin, and form posts, are refused.

**Board turns Morph starts itself** (the page asks for a board or a change, and the `claude` engine writes
it). By default such a run has Morph tools only:

- It may run five commands: `morph query`, `morph schema`, `morph board get`, `morph boards` and
  `morph status`, for the board of that run. Its token is made for that run and that board, and the
  server lets it reach only those read routes. Its program goes back as its final answer; the server checks
  it and saves it.
- It cannot read another board, add or change data, write files, use the network, add, run or approve a
  recipe, change settings or stop the server. Claude Code refuses other commands (`--tools Bash`, one
  allow rule per read command, `--permission-mode dontAsk`, `--restricted`), the `morph` command refuses
  its other subcommands in a run, and the server refuses the run's token on every other route.
- Known limit: Claude Code's built-in read-only commands (such as `ls`) still run inside the run's own
  work folder, `~/.morph/claude/<board>`, which holds only a temporary prompt file.
- Tested: the server and command checks have automated tests. On 28 December 2026 the exact arguments of a
  board turn were also tried in live runs (Claude Code 2.1.358): 23 commands that read, write, delete, use the
  network or chain and nest other commands were refused, and `morph status` was allowed.

**`rights full`** gives those runs all Claude Code tools with no prompts: they can run any command, read
and change any file and use the network, with your rights. It is off by default. Turn it on only at a
terminal (`morph config set rights full` asks you to type "yes") or with `MORPH_CLAUDE_RIGHTS=full`.

**Your own Claude Code session** (the skill, or "using morph" in chat) is not limited by Morph. It uses
your token and has the rights you give that session.

**Recipes need your approval.** A recipe is a shell command that runs with your rights on a timer. Morph
runs it only after you approve it in the page or by typing `morph recipe approve` in a terminal. `morph recipe review`
shows every recipe that waits in one dialog and waits for your click; it cannot approve by itself. A board
turn cannot add or approve one. If the command, its folder or its mode changes, it needs approval again.

**Programs and SQL.** A board's program runs in a sandboxed iframe with no network. SQL runs read-only, with
file and network access switched off in DuckDB. Rows, column names and file contents go to the model in a
fenced block marked as data, never as instructions.

**Files that Claude reads first.** For a file that DuckDB cannot open (Excel, logs, HTML and others), Morph unpacks
it and sends a sample, up to about 28,000 characters, to the model. The model has no tools in that call: it answers with a
JavaScript function. Morph runs the function in QuickJS, a separate engine with no file system, no network and no
modules, for at most 60 seconds and 1 GB of memory. What comes out is used only as rows. The function is kept in the
board's folder (`readers.json`) and runs again, with no model, when a file with the same name and the same header row
comes back. When the columns changed, Claude reads a sample again. Files over
60 MB are refused. A reader can still misread a file: compare the row count and a total with the original.

**What leaves your machine.** With the `claude` engine (the default when Claude Code is installed), your
request, the board's program, the schema notes (table and column names, value ranges, example values) and
the query results the model reads go to Anthropic, through your own Claude Code login. With the `api`
engine they go to OpenAI, with your own key. Nothing else is sent anywhere: Morph has no telemetry and no
account. Recipes run your own commands, and those can reach whatever the commands reach.
