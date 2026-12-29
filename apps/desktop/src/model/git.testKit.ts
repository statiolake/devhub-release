/** The machine's git, as the tests run it. */

import { execFileSync } from "node:child_process";

/** Nobody's own identity, configuration or hooks: a repository made in a test belongs to nobody. */
export const GIT_ENVIRONMENT = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "DevHub Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "DevHub Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

/** What `git <args>` prints in `cwd`; what it says on the other stream goes with its failure. */
export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    env: { ...process.env, ...GIT_ENVIRONMENT },
  });
