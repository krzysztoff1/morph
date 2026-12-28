// A notice on the person's desktop. The text goes to the system command as arguments, never into a script, so
// nothing in the data can run. `morph config set notify off` (or MORPH_NOTIFY=off) turns it off.
import type { Notice } from "./alerts";

export const notifyCommand = ({ title, text }: Notice, platform: string = process.platform): string[] | null => {
  const plain = (value: string, length: number) => value.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, length);
  const [head, body] = [plain(title, 80), plain(text, 240)];
  if (platform === "darwin") return ["/usr/bin/osascript", "-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", "--", head, body];
  if (platform === "linux") return ["notify-send", "--app-name=Morph", "--", head, body];
  return null;
};

export const notify = (notice: Notice) => {
  if (process.env.MORPH_NOTIFY === "off") return;
  const command = notifyCommand(notice);
  if (!command) return;
  try { Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }); } catch (error) { console.warn("[notify]", (error as Error).message); }
};
