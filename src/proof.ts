// What an exported board says about its own checks: for each block, the verdict of the audit when it still holds
// for the exported version, else what the host's rules found. A block that no model compared with its title says so,
// so a reader never takes "no rule found a problem" for more than it is.
import { currentAudit, type Audit } from "./audit";
import type { Session } from "./agent";
import type { Cell } from "./document";
import type { Finding } from "./lint";

export type Proof = { name: string; title: string; verdict: "ok" | "warn" | "wrong"; audited: boolean; text: string };

const titleOf = (cell: Cell) => {
  const title = cell.source.match(/<Card\b[^>]*?\btitle="([^"]*)"/)?.[1];
  if (title) return title;
  // A title that follows a click (title={pick ? `…` : "Largest customers"}): its text when nothing is picked.
  const plain = cell.source.match(/<Card\b[^>]*?\btitle=\{[^}]*(?:\$\{[^}]*\}[^}]*)*:\s*"([^"]*)"\s*\}/)?.[1];
  if (plain) return plain;
  if (/<Stat\b/.test(cell.source) && !/<Card\b/.test(cell.source)) return "Key numbers";
  return cell.name.replace(/[-_]+/g, " ").replace(/^\w/, (char) => char.toUpperCase());
};

export const proofOf = (session: Session & { audit?: Audit }, cells: Cell[], findings: Finding[]): Proof[] => {
  const audit = currentAudit({ ...session, cells })?.blocks ?? {};
  // The board, compose and next cells draw no block of their own.
  return cells.filter((cell) => !["board", "compose", "next"].includes(cell.name) && /\bdata\./.test(cell.source)).map((cell) => {
    const entry = audit[cell.name];
    const rules = findings.filter((item) => item.block === cell.name);
    const head = { name: cell.name, title: titleOf(cell) };
    if (entry) return { ...head, verdict: rules.length && entry.verdict === "ok" ? "warn" : entry.verdict, audited: true, text: [entry.definition, entry.verdict !== "ok" ? entry.problem : rules[0]?.text ?? ""].filter(Boolean).join(" ") };
    return { ...head, verdict: rules.length ? "warn" : "ok", audited: false, text: rules.map((item) => item.text).join("; ") };
  });
};
