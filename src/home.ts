// Morph's one home for all projects: ~/.morph, or MORPH_HOME. Boards, the port file and the log live here.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const HOME = resolve(process.env.MORPH_HOME || join(homedir(), ".morph"));
