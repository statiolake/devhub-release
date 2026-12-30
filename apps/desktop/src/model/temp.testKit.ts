/**
 * The folders tests make, and their end.
 *
 * A run of tests (vitest, an app test, an Electron suite) has one folder,
 * `/tmp/dhXXXXXX`, and is given it as its temporary place (`TMPDIR`): what
 * its tests make, and what the programs they start leave there, is in it, and
 * goes with it as the run ends. A run that was killed ends nothing; the next
 * one removes what it left. Within the run a test file's own go as the file
 * ends (`test/sharedProcess.ts`).
 *
 * `tempDirs.guard.test.ts` refuses a test that makes one by itself.
 */

import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

/**
 * `/tmp` by its name: it is short on every machine these tests run on, and
 * macOS puts its own `$TMPDIR` fifty bytes deep. A socket's path has to fit in
 * `sun_path`, 104 bytes there with its NUL.
 */
const PLACE = "/tmp";
const RUN = /^dh[A-Za-z0-9]{6}$/u;
/** In a run's folder: the machine and the process whose run it is. */
const OWNER = ".devhub-test-run";

/**
 * One for the process, not for this module: the files of a worker share the
 * process and forget its modules (`test/freshModules.ts`).
 */
const KEPT = Symbol.for("devhub.testFolders");
const made =
  (Reflect.get(process, KEPT) as Set<string> | undefined) ?? new Set<string>();
Reflect.set(process, KEPT, made);

/** The tree is a test's: a folder it made unreadable is opened again. */
function openFolders(directory: string): void {
  try {
    chmodSync(directory, 0o700);
    for (const entry of readdirSync(directory, { withFileTypes: true }))
      if (entry.isDirectory()) openFolders(join(directory, entry.name));
  } catch {
    // Gone meanwhile; one that stays fails the removal, which says it.
  }
}

/** Tried for `tries` × 50 ms: a child that is ending may still write there. */
function removeFolder(directory: string, tries: number): void {
  for (let left = tries; ; left -= 1) {
    try {
      rmSync(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      if (left <= 1) throw error;
      openFolders(directory);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** What killed runs left: this person's, of this machine, their process gone. */
function removeDeadRuns(): void {
  for (const name of readdirSync(PLACE)) {
    if (!RUN.test(name)) continue;
    const directory = join(PLACE, name);
    try {
      if (statSync(directory).uid !== process.getuid?.()) continue;
      const [machine, pid] = readFileSync(join(directory, OWNER), "utf8").split(
        "\n",
      );
      if (machine === hostname() && !isRunning(Number(pid)))
        removeFolder(directory, 2);
    } catch {
      // Not a run's, or another run is removing it at this moment.
    }
  }
}

/**
 * The run's folder, and `TMPDIR` for this process and what it starts. Gone
 * with `end`, or as the process exits.
 */
export function openTestRun(): { readonly folder: string; end(): void } {
  removeDeadRuns();
  const folder = mkdtempSync(join(PLACE, "dh"));
  writeFileSync(join(folder, OWNER), `${hostname()}\n${String(process.pid)}\n`);
  process.env.TMPDIR = folder;
  const end = (): void => {
    process.off("exit", end);
    removeFolder(folder, 100);
  };
  process.on("exit", end);
  return { folder, end };
}

/** The run this process is in; one of its own if nothing opened one. */
function runFolder(): string {
  const place = tmpdir();
  return existsSync(join(place, OWNER)) ? place : openTestRun().folder;
}

/**
 * Canonical, as every root DevHub keeps is (`cli/canonical.ts`): on a Mac
 * `/tmp` is a symlink to `/private/tmp`, and what a program says of a path
 * there (its cwd, a module's URL, a permission's resource) is the resolved
 * one.
 */
export function makeTempDir(prefix: string): string {
  const directory = realpathSync(mkdtempSync(join(runFolder(), prefix)));
  made.add(directory);
  return directory;
}

/** For Unix sockets, and whatever sits beside them: as short as can be. */
export function makeSocketDir(): string {
  const directory = mkdtempSync(join(runFolder(), "s"));
  made.add(directory);
  return directory;
}

/** Those of the test file that ends. One that cannot go yet goes with the run. */
export function removeTempDirs(): void {
  for (const directory of made) {
    try {
      removeFolder(directory, 2);
    } catch {
      // The run's end tries for longer, and says it when it cannot.
    }
  }
  made.clear();
}
