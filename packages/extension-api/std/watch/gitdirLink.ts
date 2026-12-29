/**
 * The path a worktree's `.git` file links to, as written. DevHub reads with
 * it too, through the symlink `apps/desktop/src/model/gitdirLink.ts`, so it
 * imports nothing and uses no Node or DOM types.
 */
export function gitdirLink(dotGit: string): string | undefined {
  return /^gitdir:[ \t]*(\S.*?)\s*$/mu.exec(dotGit)?.[1];
}
