/**
 * Which GitHub repository this checkout is: the one place a build asks.
 *
 * The same tree lives in two repositories, the development one and its
 * public mirror, `<name>-release`, which holds a byte-for-byte snapshot of
 * the development one's `main` (`docs/release-mirror.md`). Nothing in the
 * tree names either: a build reads where it is from `git remote get-url
 * origin`, and anything it fetches from "its" repository's releases (the
 * tools release, `fetch-binaries.mjs`) it looks for there.
 *
 * `releaseRepositories` answers the repositories to look in, in order: this
 * one, then its public mirror unless this one is the mirror, then DevHub's
 * public home (`product.json`'s `homepage`, a fixed fact about where DevHub
 * is published, so a fork or a checkout without `origin` still finds the
 * release). Releases are published on the mirror (its CI runs there), so a
 * clone of the development repository finds them there when its own has
 * none. The `-release` suffix is the one naming rule, the same one
 * `.github/workflows/release-mirror.yml` follows.
 *
 * What could not be told (no git, no `origin`, an origin not on GitHub) is
 * said in `unknown`, and the caller says so with whatever else it lacks.
 */

import { spawnSync } from "node:child_process";

/** The suffix that names a repository's public mirror. */
export const MIRROR_SUFFIX = "-release";

/**
 * `owner/name` of a GitHub remote URL, in any of git's forms
 * (`https://github.com/o/n(.git)`, `git@github.com:o/n(.git)`,
 * `ssh://git@github.com/o/n(.git)`), or undefined for any other.
 */
export function githubRepository(url) {
  const named = url
    .trim()
    .match(
      /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/u,
    );
  return named === null ? undefined : `${named[1]}/${named[2]}`;
}

/**
 * `{ repositories, unknown? }`: the repositories to look for this
 * checkout's releases in, and why this checkout's own could not be told.
 */
export function releaseRepositories(directory, homepage) {
  const home = githubRepository(homepage ?? "");
  const own = checkoutRepository(directory);
  const repositories =
    "reason" in own
      ? []
      : own.repository.endsWith(MIRROR_SUFFIX)
        ? [own.repository]
        : [own.repository, `${own.repository}${MIRROR_SUFFIX}`];
  if (home !== undefined && !repositories.includes(home)) {
    repositories.push(home);
  }
  return "reason" in own
    ? { repositories, unknown: own.reason }
    : { repositories };
}

/** `{ repository }` of `origin` in `directory`, or `{ reason }` there is none. */
function checkoutRepository(directory) {
  const asked = spawnSync("git", ["remote", "get-url", "origin"], {
    cwd: directory,
    encoding: "utf8",
  });
  if (asked.error !== undefined) {
    return { reason: `git could not be run (${asked.error.message})` };
  }
  if (asked.status !== 0) {
    return {
      reason: `\`git remote get-url origin\` failed: ${asked.stderr.trim() || `exit ${asked.status}`}`,
    };
  }
  const url = asked.stdout.trim();
  const repository = githubRepository(url);
  if (repository === undefined) {
    const shown = url.replace(/\/\/[^@/]+@/u, "//…@");
    return { reason: `origin (${shown}) is not a GitHub repository` };
  }
  return { repository };
}
