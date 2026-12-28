// Queries that a headless Claude Code turn runs go through the morph command line and the server's
// /api/query route. The turn that waits for them listens here, so the page sees each query and its rows.
export type QueryEvent = { id: string; name: string; title: string; state: "running" | "done" | "error"; sql?: string; columns?: string[]; rows?: unknown[][]; ms?: number; error?: string };
type Listener = (event: QueryEvent) => void;

const listeners = new Map<string, Set<Listener>>();

export const watchQueries = (board: string, listener: Listener) => {
  const set = listeners.get(board) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(board, set);
  return () => { set.delete(listener); };
};

export const queryEvent = (board: string, event: QueryEvent) => {
  for (const listener of listeners.get(board) ?? []) listener(event);
};
