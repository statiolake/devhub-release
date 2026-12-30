/** What a test needs of the machine's files: a program, permissions, a socket. */

import { createConnection } from "node:net";
import { makeTempDir } from "./temp.testKit.js";
import type { Lack } from "./needs.testKit.js";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Whether this process is held to file permissions: root's is not (it has
 * CAP_DAC_OVERRIDE), so a test that makes a directory unreadable or unwritable
 * to see a failure cannot see one as root. Asked of the filesystem, not of the
 * user id: root without the capability is held too.
 */
const HELD_TO_PERMISSIONS: boolean = (() => {
  const directory = makeTempDir("permissions-");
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
  }
})();

export const lacksPermissions: Lack = HELD_TO_PERMISSIONS
  ? undefined
  : "This process is not held to file permissions (root): `scripts/test-local.sh` runs the tests as devhub-test.";

/** `script` is for /bin/sh; anyone may run it. */
export function shellProgram(path: string, script: string): string {
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}

export const socketAnswers = (path: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
