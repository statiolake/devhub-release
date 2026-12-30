import {
  type GitHubItem,
  parseGitHubItemUrl,
  type Checks,
  type KnownItem,
  type PullState,
} from "./github.js";

/** Open and on no Project unless `over` says. */
export function knownItem(
  url: string,
  over: Partial<KnownItem> = {},
): KnownItem {
  return {
    ...itemAt(url),
    nodeId: `node:${url}`,
    title: "",
    state: "open",
    boards: [],
    ...over,
  };
}

export function checksOf(state: Checks["state"]): Checks {
  return {
    state,
    total: 1,
    failing: state === "failing" ? 1 : 0,
    pending: state === "pending" ? 1 : 0,
  };
}

/** Nothing unresolved, no review, no checks unless said. */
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

export const aChecks = (over: Partial<Checks> = {}): Checks => ({
  state: "failing",
  total: 1,
  failing: 0,
  pending: 0,
  ...over,
});

export function itemAt(url: string): GitHubItem {
  const item = parseGitHubItemUrl(url);
  if (item === undefined) throw new Error(`not an item's URL: ${url}`);
  return item;
}
