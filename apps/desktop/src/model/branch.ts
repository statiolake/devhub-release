export interface Branch {
  /** Its short name: `main`, `feature/128-x` — the local name it has or would have. */
  readonly name: string;
  /** The remote it is only on. */
  readonly remote?: string;
  readonly committedAt: number;
  /** The repository's own folder included. */
  readonly worktree?: string;
}
