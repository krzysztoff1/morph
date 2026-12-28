// The worker behind openFile and runReader (reader.ts): one job in, its result or its error out.
import { open, runHere, type Job } from "./reader";

declare const self: Worker;
self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    self.postMessage({ value: "open" in data ? open(data.open.input, data.open.name) : await runHere(data.run.code, data.run.file, data.run.limit) });
  } catch (error) {
    self.postMessage({ error: String((error as Error)?.message ?? error) });
  }
};
