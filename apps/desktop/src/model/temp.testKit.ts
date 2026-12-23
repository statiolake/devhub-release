/**
 * A throwaway directory in the system's temp directory, removed when its
 * test file ends (`test/sharedProcess.ts` calls `removeTempDirs`), so that no
 * test leaves one behind. `/tmp` once held 700,000 directories that one test
 * file made on each run and never removed, and code that lists a directory
 * there (a glob root marker's walk up, `lsp/client.ts` `rootOf`) took seconds.
 * A directory in the checkout is `scratch.testKit.ts`'s `makeScratchDir`.
 */

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What `makeTempDir` made in this test file. */
const made = new Set<string>();

/**
 * Canonical, as every root DevHub keeps is (`cli/canonical.ts`): on a Mac
 * the temp directory is under `/var`, a symlink to `/private/var`, and what
 * a program says of a path there (its cwd, a module's URL, a permission's
 * resource) is the resolved one.
 */
export function makeTempDir(prefix: string): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.add(directory);
  return directory;
}

/** Remove every directory `makeTempDir` made: the test file has ended. */
export function removeTempDirs(): void {
  for (const directory of made)
    rmSync(directory, { recursive: true, force: true });
  made.clear();
}
