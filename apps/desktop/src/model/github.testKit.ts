/** Issues and pull requests for tests: a URL, and what the test says of it. */

import {
  type GitHubItem,
  parseGitHubItemUrl,
  type Checks,
  type KnownItem,
  type PullState,
} from "./github.js";

/** The item at `url` as read: open and on no Project unless `over` says. */
export function knownItem(
  url: string,
  over: Partial<KnownItem> = {},
): KnownItem {
  const item = parseGitHubItemUrl(url);
  if (item === undefined) throw new Error(`not an item's URL: ${url}`);
  return {
    ...item,
    nodeId: `node:${url}`,
    title: "",
    state: "open",
    boards: [],
    ...over,
  };
}

/** Checks by their verdict: one of it, of one. */
export function checksOf(state: Checks["state"]): Checks {
  return {
    state,
    total: 1,
    failing: state === "failing" ? 1 : 0,
    pending: state === "pending" ? 1 : 0,
  };
}

/** What was read of a pull request: nothing unresolved, no review, no checks unless said. */
export function pullState({
  unresolved = 0,
  checks,
  ...rest
}: Omit<PullState, "conversations" | "checks"> & {
  readonly unresolved?: number;
  readonly checks?: Checks["state"];
} = {}): PullState {
  return {
    conversations: { unresolved, uncounted: 0 },
    ...(checks === undefined ? {} : { checks: checksOf(checks) }),
    ...rest,
  };
}

/** A whole `Checks`: a test names what its case is about. */
export const aChecks = (over: Partial<Checks> = {}): Checks => ({
  state: "failing",
  total: 1,
  failing: 0,
  pending: 0,
  ...over,
});

/** The Issue or pull request `url` is a page of, as a test names one. */
export function itemAt(url: string): GitHubItem {
  const item = parseGitHubItemUrl(url);
  if (item === undefined) throw new Error(`not an item's URL: ${url}`);
  return item;
}
