// Large arrays arrive from a sandbox once and are referenced by id in the tree.
// Each page has its own sandbox, so ids get the page's scope as a prefix.
const blobs = new Map();

export const addBlobs = (scope, incoming) => {
  for (const id of Object.keys(incoming || {})) blobs.set(`${scope}:${id}`, Object.freeze(incoming[id]));
};
// Rewrites the references in a fresh tree to scoped ids, and returns the ids it found.
export const scopeTree = (scope, tree) => {
  const used = new Set();
  const walk = (value) => {
    if (!value || typeof value !== "object") return;
    if ("__big" in value) {
      value.__big = `${scope}:${value.__big}`;
      used.add(value.__big);
      return;
    }
    for (const key in value) walk(value[key]);
  };
  walk(tree);
  return used;
};
export const pruneBlobs = (scope, used) => {
  const prefix = `${scope}:`;
  for (const id of blobs.keys()) if (id.startsWith(prefix) && !used.has(id)) blobs.delete(id);
};
export const dropBlobs = (scope) => pruneBlobs(scope, new Set());
export const deref = (value) => (value && typeof value === "object" && "__big" in value ? blobs.get(value.__big) ?? [] : value);
