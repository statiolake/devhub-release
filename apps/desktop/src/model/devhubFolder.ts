/**
 * The Workspace's own DevHub folder, `.devhub/` in its folder: the
 * Workspace's settings file, which is the repository's
 * (`.devhub/editor-settings.toml`, `SETTINGS_LAYERS`), and what DevHub
 * writes there for itself (an Agent's downloads, the files dropped on an
 * Agent's tab).
 *
 * One rule keeps DevHub's own files out of git: the folder carries its own
 * `.gitignore` (`DEVHUB_FOLDER_IGNORE`), written once when DevHub first
 * writes there (`main/shell/devhubFolder.ts`), that ignores everything in
 * it but the repository's files. It ignores itself too, so a worktree shows
 * nothing new, and `git add -A` takes none of it.
 */

import { FILE_LAYERS } from "./workspaceSettings.js";

/** The folder, relative to the Workspace's folder. */
export const DEVHUB_FOLDER = ".devhub";

/** Its `.gitignore`, relative to the Workspace's folder. */
export const DEVHUB_FOLDER_IGNORE = `${DEVHUB_FOLDER}/.gitignore`;

/**
 * The files in the folder that are the repository's, by name in it: the
 * settings layers kept there (`owner: "repository"`).
 */
export const DEVHUB_FOLDER_KEPT: readonly string[] = FILE_LAYERS.filter(
  (layer) =>
    layer.owner === "repository" &&
    layer.fileName.startsWith(`${DEVHUB_FOLDER}/`),
).map((layer) => layer.fileName.slice(DEVHUB_FOLDER.length + 1));

/** What `DEVHUB_FOLDER_IGNORE` says: everything but `DEVHUB_FOLDER_KEPT`. */
export function devhubFolderIgnoreText(): string {
  return [
    "# DevHub が自分のために書くもの (ダウンロード、ドロップしたファイル) を git に入れない。",
    "# ワークスペースの設定ファイルはリポジトリのものなので除く。",
    "*",
    ...DEVHUB_FOLDER_KEPT.map((name) => `!/${name}`),
    "",
  ].join("\n");
}
