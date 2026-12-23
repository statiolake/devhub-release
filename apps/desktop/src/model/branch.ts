/** A branch of a repository that a worktree can be made on. */
export interface Branch {
  /** Its short name: `main`, `feature/128-x` — the local name it has or would have. */
  readonly name: string;
  /** The remote it is only on, when there is no local branch of the name yet. */
  readonly remote?: string;
  /** Its tip's commit time, in ms since the epoch. */
  readonly committedAt: number;
  /** The worktree it is checked out in, the repository's own folder included. */
  readonly worktree?: string;
}
