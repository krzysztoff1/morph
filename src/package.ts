// Where this package lives and what it is. Every path Morph reads is relative to the package root,
// never to the current folder, so the command line works from an installed package (bunx) too.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { HOME } from "./home";

export const ROOT = resolve(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
export const PACKAGE: string = manifest.name;
export const VERSION: string = manifest.version;
// The zero-install command, for text that an agent or a person copies.
export const BUNX = `bunx ${PACKAGE}`;

// A stable command at <home>/bin/morph. The skill calls it, so the skill keeps working when the bunx
// cache moves or is cleaned: it runs this package from where it was installed while that folder exists,
// and falls back to bunx with the same version when it does not. It also keeps the home it was made for.
export const shimPath = (home = HOME) => join(home, "bin", "morph");
const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;
export const shimText = (home = HOME, root = ROOT, bun = process.execPath) => `#!/bin/sh
# Written by morph setup (${PACKAGE} ${VERSION}). Runs the morph command line.
[ -n "$MORPH_HOME" ] || MORPH_HOME=${quote(home)}
export MORPH_HOME
BUN=${quote(bun)}
[ -x "$BUN" ] || BUN=bun
ROOT=${quote(root)}
if [ -f "$ROOT/cli/morph.ts" ]; then exec "$BUN" "$ROOT/cli/morph.ts" "$@"; fi
exec "$BUN" x ${PACKAGE}@${VERSION} "$@"
`;

// Writes the shim when it is missing or different. Returns what happened.
export const writeShim = (home = HOME): "written" | "updated" | "same" => {
  const path = shimPath(home);
  const text = shimText(home);
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  if (before === text) return "same";
  mkdirSync(join(home, "bin"), { recursive: true });
  writeFileSync(`${path}.tmp`, text);
  chmodSync(`${path}.tmp`, 0o755);
  renameSync(`${path}.tmp`, path);
  return before === null ? "written" : "updated";
};
