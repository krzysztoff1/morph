// Pictures of a board for `morph shot`: an installed Chrome (or Chromium, Edge, Brave) opens the board headless, in a
// profile of its own that is deleted after, and saves PNG files. Nothing is downloaded, and the person's browser is not
// touched. The page itself says when it has settled and where its sections are (window.morphShot in web/app.js).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAC = ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser", "Google Chrome Canary"];
const LINUX = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"];

// MORPH_CHROME wins, also when it is wrong: then the person hears about it.
export const findBrowser = (env: Record<string, string | undefined> = process.env, platform: string = process.platform, exists = existsSync, which: (name: string) => string | null = (name) => Bun.which(name)) => {
  if (env.MORPH_CHROME) return exists(env.MORPH_CHROME) ? env.MORPH_CHROME : null;
  if (platform === "darwin") {
    for (const root of ["/Applications", join(env.HOME ?? "", "Applications")]) for (const name of MAC) {
      const path = join(root, `${name}.app`, "Contents", "MacOS", name);
      if (exists(path)) return path;
    }
  }
  for (const name of LINUX) { const path = which(name); if (path) return path; }
  return null;
};
export const noBrowser = (env: Record<string, string | undefined>, url: string) => `${env.MORPH_CHROME ? `MORPH_CHROME names ${env.MORPH_CHROME}, which does not exist` : "found no Chrome, Chromium, Edge or Brave on this machine"}, so there is no picture. Install one, or set MORPH_CHROME to the browser's program file. Without one, look at the board in any browser you can drive: ${url}`;

type Box = { x: number; y: number; width: number; height: number };
export type Look = { error?: string; height?: number; problems?: string[]; settled?: boolean };
export type Shot = { name: string; path: string };

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const LIMIT = 45000;

// One tab over the DevTools protocol, with Bun's own WebSocket.
const connect = async (url: string) => {
  const socket = new WebSocket(url);
  const open = new Map<number, { done: (value: any) => void; fail: (error: Error) => void }>();
  await new Promise<void>((done, fail) => { socket.onopen = () => done(); socket.onerror = () => fail(new Error("the browser refused the connection")); });
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    const call = open.get(message.id);
    if (!call) return;
    open.delete(message.id);
    if (message.error) call.fail(new Error(message.error.message)); else call.done(message.result);
  };
  socket.onclose = () => { for (const call of open.values()) call.fail(new Error("the browser closed")); open.clear(); };
  let last = 0;
  const send = (method: string, params: object = {}) => new Promise<any>((done, fail) => { const id = ++last; open.set(id, { done, fail }); socket.send(JSON.stringify({ id, method, params })); });
  const run = async (expression: string) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description?.split("\n")[0] ?? exceptionDetails.text);
    return result.value;
  };
  return { send, run, close: () => socket.close() };
};

export const takeShots = async (browser: string, options: { url: string; out: string; width: number; height: number; block: string | null }): Promise<{ look: Look; shots: Shot[] }> => {
  const profile = mkdtempSync(join(tmpdir(), "morph-shot-"));
  const child = spawn(browser, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--hide-scrollbars", "--mute-audio",
    // In a container the only user is often root, and Chrome refuses its own sandbox there.
    ...(process.platform === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    `--window-size=${options.width},${options.height}`, "about:blank",
  ], { stdio: "ignore" });
  const gone = new Promise<void>((done) => { child.on("exit", () => done()); child.on("error", () => done()); });
  let tab: Awaited<ReturnType<typeof connect>> | null = null;
  const work = async () => {
    const portFile = join(profile, "DevToolsActivePort");
    for (let tries = 0; !existsSync(portFile) || !readFileSync(portFile, "utf8").includes("\n"); tries++) {
      if (tries > 150 || child.exitCode !== null) throw new Error(`${browser} did not start headless`);
      await wait(100);
    }
    const port = readFileSync(portFile, "utf8").split("\n")[0];
    const targets: any[] = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    tab = await connect(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
    const screen = (height: number) => tab!.send("Emulation.setDeviceMetricsOverride", { width: options.width, height, deviceScaleFactor: 2, mobile: false });
    await screen(options.height);
    await tab.send("Page.enable");
    await tab.send("Page.navigate", { url: options.url });
    for (let tries = 0; !(await tab.run("typeof window.morphShot === 'function'").catch(() => false)); tries++) {
      if (tries > 100) throw new Error("the board's page did not load");
      await wait(100);
    }
    const look: Look = await tab.run("window.morphShot()");
    if (look.error) throw new Error(look.error);
    // The board now has a fixed height, so a taller window shows the detail section and moves nothing.
    await screen(Math.max(look.height!, options.height));
    const boxes: Record<string, Box> = await tab.run(`window.morphShotBoxes(${JSON.stringify(options.block)})`);
    mkdirSync(options.out, { recursive: true });
    const shots: Shot[] = [];
    for (const [name, box] of Object.entries(boxes)) {
      const { data } = await tab.send("Page.captureScreenshot", { format: "png", clip: { ...box, scale: 1 } });
      const path = join(options.out, `${name}.png`);
      writeFileSync(path, Buffer.from(data, "base64"));
      shots.push({ name, path });
    }
    return { look, shots };
  };
  let timer: Timer | undefined;
  try {
    return await Promise.race([work(), new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(`no picture after ${LIMIT / 1000} s`)), LIMIT); })]);
  } finally {
    clearTimeout(timer);
    (tab as any)?.close();
    child.kill();
    await Promise.race([gone, wait(3000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    // Its helper processes can still write for a moment.
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
};
