#!/usr/bin/env node
// The package's command. It is plain JavaScript so that Node can read it too: Morph runs only on Bun,
// so under Node it hands over to Bun when Bun is installed, and otherwise says so in one line.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = join(dirname(fileURLToPath(import.meta.url)), "morph.ts");
if (process.versions.bun) {
  await import(cli);
} else {
  const candidates = [process.env.MORPH_BUN, process.env.BUN_INSTALL && join(process.env.BUN_INSTALL, "bin", "bun"), join(homedir(), ".bun", "bin", "bun"), "bun"];
  let ran = null;
  for (const bun of candidates) {
    if (!bun || (bun !== "bun" && !existsSync(bun))) continue;
    ran = spawnSync(bun, [cli, ...process.argv.slice(2)], { stdio: "inherit" });
    if (!ran.error) break;
  }
  if (!ran || ran.error) {
    console.error("Morph needs Bun: https://bun.sh");
    process.exit(1);
  }
  process.exit(ran.status ?? 1);
}
