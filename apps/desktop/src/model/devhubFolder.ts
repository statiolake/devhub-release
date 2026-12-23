/**
 * The Workspace's own DevHub folder, `.devhub/` in its folder: the
 * Workspace's settings file, which is the repository's (its layer in
 * `SETTINGS_LAYERS`), and what DevHub
 * writes there for itself (an Agent's downloads, the files dropped on an
 * Agent's tab).
 *
 * One rule keeps DevHub's own files out of git: the folder carries its own
 * `.gitignore`, written once when DevHub first writes there
 * (`main/shell/devhubFolder.ts`), that ignores everything in it but the
 * repository's files. It ignores itself too, so a worktree shows
 * nothing new, and `git add -A` takes none of it.
 */

/** The folder, relative to the Workspace's folder. */
export const DEVHUB_FOLDER = ".devhub";
