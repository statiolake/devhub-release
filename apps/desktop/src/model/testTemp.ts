/**
 * A throwaway directory in the system's temp directory, removed when its
 * test file ends (`test/sharedProcess.ts` calls `removeTempDirs`), so that no
 * test leaves one behind. `/tmp` once held 700,000 directories that one test
 * file made on each run and never removed, and code that lists a directory
 * there (a glob root marker's walk up, `lsp/client.ts` `rootOf`) took seconds.
 * A directory in the checkout is `testScratch.ts`'s `makeScratchDir`.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What `makeTempDir` made in this test file. */
const made = new Set<string>();

export function makeTempDir(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  made.add(directory);
  return directory;
}

/** Remove every directory `makeTempDir` made: the test file has ended. */
export function removeTempDirs(): void {
  for (const directory of made)
    rmSync(directory, { recursive: true, force: true });
  made.clear();
}
