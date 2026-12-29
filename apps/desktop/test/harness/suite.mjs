/**
 * What every suite that runs as the main process of DevHub's own Electron does
 * around its tests (`test/under-electron.sh` starts it).
 */

import { createRequire } from "node:module";
import { join } from "node:path";
import { PAGE_SCHEME_PRIVILEGES } from "../../src/model/origins.ts";

const { app, protocol } = createRequire(import.meta.url)("electron");

const told = (error) => String(error?.stack ?? error);

/** Says how many failed, a suite's last line, and gives it back. */
export const sayFailed = (failed) => {
  console.log(failed === 0 ? "# all passed" : `# ${String(failed)} failed`);
  return failed;
};

/**
 * Ends the run, failed and said: what a failure outside a test does (the
 * set-up, a timed-out test's work going on), rather than leave Electron up
 * behind its error dialog with nothing to do.
 */
export const abort = (error) => {
  console.log(`not ok - the run\n  ${told(error)}`);
  app.exit(1);
};
process.on("unhandledRejection", abort);
process.on("uncaughtException", abort);

/**
 * This process as the suite's own main: its profile in the run's scratch
 * directory, which is returned (made, and removed once Electron has gone, by
 * run-under-electron.sh: Chromium still writes the profile while it quits);
 * DevHub's page scheme and `schemes`, as `main.ts` registers them; and up with
 * no window open.
 */
export function ownMain({
  scratch = process.env.DEVHUB_TEST_SCRATCH,
  schemes = [],
} = {}) {
  if (!scratch)
    throw new Error(
      "no scratch directory: run this through its run-under-electron.sh",
    );
  app.setPath("userData", join(scratch, "profile"));
  app.on("window-all-closed", () => undefined);
  protocol.registerSchemesAsPrivileged([PAGE_SCHEME_PRIVILEGES, ...schemes]);
  return scratch;
}

/**
 * `main` once Electron is ready, and the run's end: 0 where it returns nothing
 * or 0, else 1.
 *
 * Not `await app.whenReady()` in the suite: Electron says it is ready only
 * once its entry module has finished, and a wait for it at the top never does.
 */
export function runMain(main) {
  app
    .whenReady()
    .then(main)
    .then((failed) => app.exit(failed ? 1 : 0))
    .catch(abort);
}

/**
 * The suite's tests, one after another, each said as it ends. One fails when
 * it throws or takes longer than its `seconds`, and the next goes on.
 *
 * - `only`: the tests to run, when not all: parts of their names, separated
 *   by `|`. For running one test, or one after another, many times; the run's
 *   order is kept, and a test left out may leave out what a later one starts
 *   from. Set but empty is every test.
 * - `before`, `after`: around each; `after` hears whether it failed.
 * - `stuck`: what a timed-out one is said to have been at.
 */
export function suite({ only, seconds: each, before, after, stuck }) {
  const parts = only?.split("|").filter(Boolean) ?? [];
  let failed = 0;
  return {
    async test(name, run, seconds = each) {
      if (parts.length > 0 && !parts.some((part) => name.includes(part)))
        return;
      const started = Date.now();
      let timer;
      let lost = false;
      before?.();
      try {
        await Promise.race([
          run(),
          new Promise((_, reject) => {
            timer = setTimeout(async () => {
              const at = await stuck?.();
              reject(
                new Error(
                  `timed out after ${String(seconds)}s${at === undefined ? "" : `, ${at}`}`,
                ),
              );
            }, seconds * 1000);
          }),
        ]);
        console.log(`ok - ${name} (${String(Date.now() - started)} ms)`);
      } catch (error) {
        lost = true;
        failed += 1;
        console.log(
          `not ok - ${name}\n  ${told(error).replaceAll("\n", "\n  ")}`,
        );
      } finally {
        clearTimeout(timer);
        await after?.(lost);
      }
    },
    /** How many failed, said last. */
    ended() {
      return sayFailed(failed);
    },
  };
}
