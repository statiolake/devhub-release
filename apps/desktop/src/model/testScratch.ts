/**
 * A throwaway directory for tests that touch the filesystem.
 *
 * It lives in the repository rather than the OS temp directory on purpose: a
 * sandboxed and an unsandboxed process disagree about where `$TMPDIR` is, and a
 * test that writes to one and reads from the other fails in a way that has
 * nothing to do with the code under test. `.test-scratch/` is gitignored.
 */

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../.test-scratch/", import.meta.url));

export function makeScratchDir(prefix: string): string {
  mkdirSync(ROOT, { recursive: true });
  return mkdtempSync(join(ROOT, `${prefix}-`));
}

/**
 * A throwaway directory for a test's Unix sockets, and whatever sits beside them.
 *
 * Not under `.test-scratch/`. A socket's path has to fit in `sun_path`, 104
 * bytes on macOS with its NUL, and a directory inside the checkout is as deep
 * as wherever the checkout happens to be: a worktree a few directories further
 * down put every such socket past the limit, and the tests failed on where the
 * repository was rather than on the code. `/tmp` is short on every machine
 * these tests run on — named literally, because macOS puts `$TMPDIR` fifty
 * bytes deep — so the length of a socket's path is this directory's plus a
 * name the test chose.
 */
export function makeSocketDir(prefix: string): string {
  return mkdtempSync(join("/tmp", `dh-${prefix}-`));
}

export function removeScratchDir(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

/**
 * Whether this process is held to file permissions: a directory made
 * read-only refuses it a write. Root's is not (it has CAP_DAC_OVERRIDE), so
 * a test that makes a directory unreadable or unwritable to see a failure
 * cannot see one as root. `scripts/test-local.sh` runs the tests as the
 * unprivileged `devhub-test` for that, and CI's runners are not root; a
 * root run outside it skips those tests and says why (`skipUnlessHeld`).
 * Asked of the filesystem, not of the user id: root without the capability
 * is held too.
 */
export const HELD_TO_PERMISSIONS: boolean = (() => {
  const directory = makeScratchDir("permissions");
  try {
    chmodSync(directory, 0o500);
    try {
      writeFileSync(join(directory, "probe"), "");
      return false;
    } catch {
      return true;
    }
  } finally {
    chmodSync(directory, 0o700);
    removeScratchDir(directory);
  }
})();

/** Skip the running test, saying why, where file permissions do not bind. */
export function skipUnlessHeld(context: {
  skip: (note?: string) => void;
}): void {
  if (!HELD_TO_PERMISSIONS)
    context.skip(
      "this process is not held to file permissions (root): scripts/test-local.sh runs this as devhub-test",
    );
}
