// What the morph command allows inside a headless board turn. The server sets MORPH_ENGINE_RUN=1 and
// MORPH_BOARD for the claude run; there only the read commands of that board work. The server checks
// the same with the run's token (src/guard.ts, engineGate); this is the first of the two checks.
export const ENGINE_COMMANDS = ["status", "boards", "schema", "query", "board get", "help"];
export const engineRefusal = (argv: string[], flagged: Record<string, string | true>, env: Record<string, string | undefined>) => {
  if (env.MORPH_ENGINE_RUN !== "1") return null;
  const [first = "", second = ""] = argv;
  const name = first === "board" ? `board ${second}` : first;
  if (!ENGINE_COMMANDS.includes(name)) return `${name || "setup"} is not allowed in a board turn: only ${ENGINE_COMMANDS.join(", ")}.`;
  if (flagged.url !== undefined) return "--url is not allowed in a board turn.";
  const board = name === "board get" ? argv[2] : ["schema", "query"].includes(name) ? second : null;
  if (board !== null && env.MORPH_BOARD && board !== env.MORPH_BOARD) return `a board turn may only read its own board (${env.MORPH_BOARD}).`;
  return null;
};
