/**
 * One Node worker for many test files, its process put back between them.
 *
 * The Node files share a worker (`vite.config.ts`) so that each does not pay
 * for a worker of its own. What a fresh worker gave a file for free is given
 * here instead: when the file ends, the environment variables and any global
 * or stub it set are put back as the file found them. (A worker thread has no
 * working directory of its own to change: `process.chdir` throws in one.)
 */

import { afterAll, vi } from "vitest";
import { removeTempDirs } from "../src/model/temp.testKit.js";
import { handedOut } from "../src/main/secrets/handedOut.js";
import { flushUnwrittenFiles } from "../src/main/storage/unwrittenFiles.js";
import {
  lifecycleLeftForTests,
  resetLifecycleForTests,
} from "../src/main/shell/lifecycle.js";

const env = { ...process.env };
const globals = new Set(Reflect.ownKeys(globalThis));

afterAll(() => {
  // DevHub's lifecycle is one module's state, and the files of a worker share
  // their modules: a file that quits and does not reset
  // (`resetLifecycleForTests`) has every file after it start out quitting.
  // Said here, against the file that did it, not in the file that meets it.
  const left = lifecycleLeftForTests();
  if (left !== undefined) resetLifecycleForTests();
  // A file of DevHub's own still to be written would be
  // written after its directory was removed, and make it again.
  flushUnwrittenFiles(() => undefined);
  removeTempDirs();
  // A secret one file made up is masked in every text of the process: in the
  // next file's too, wherever its words hold it.
  handedOut.forgetForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const key of Object.keys(process.env)) {
    if (!(key in env)) delete process.env[key];
  }
  Object.assign(process.env, env);
  for (const key of Reflect.ownKeys(globalThis)) {
    // vitest's own (`__vitest_worker__` and the like) are its business.
    if (globals.has(key) || String(key).startsWith("__")) continue;
    Reflect.deleteProperty(globalThis, key);
  }
  if (left !== undefined) {
    throw new Error(
      `this file left DevHub's lifecycle moved (${left}): reset it after each test that quits (resetLifecycleForTests)`,
    );
  }
});
