/**
 * The work a worktree can hold that goes with it, by name. It imports
 * nothing: the acts that cannot be taken back read it while they are loaded.
 */

/** Its files changed, added or untracked. */
export const UNCOMMITTED = "コミットしていない変更";
export const UNPUSHED = "push していないコミット";
export const LOOSE_COMMITS = "どのブランチにもないコミット";
export const LOST_WITH_WORKTREE = "ワークツリーと一緒に失われる";
