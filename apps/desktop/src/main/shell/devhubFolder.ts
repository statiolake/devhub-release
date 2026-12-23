/**
 * The Workspace's `.devhub/` folder made ready for DevHub's own files
 * (`model/devhubFolder.ts`): the folder for them in it, and its
 * `.gitignore` when it has none. A `.gitignore` already there (the
 * repository's own, or one written before) is left as it is. Every writer of
 * DevHub's own files there goes through this first (an Agent's downloads,
 * `PageFiles.downloads`; the files dropped on an Agent's tab,
 * `EditorHost.copyDropped`). The Workspace is on this Mac for both.
 *
 * What is written "in the Workspace's folder" is written there: `.devhub/`
 * comes with the repository, and may be a link, so each folder is where it
 * really is before anything is put in it.
 */

import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DEVHUB_FOLDER } from "../../model/devhubFolder.js";
import { FILE_LAYERS } from "../../model/workspaceSettings.js";
import { isWithin } from "../../model/pathWithin.js";
import { Refusal } from "../../model/refusal.js";
import { whereReally } from "../whereReally.js";

/** Its `.gitignore`, relative to the Workspace's folder. */
export const DEVHUB_FOLDER_IGNORE = `${DEVHUB_FOLDER}/.gitignore`;

/**
 * The files in the folder that are the repository's, by name in it: the
 * settings layers kept there (`owner: "repository"`).
 */
export const DEVHUB_FOLDER_KEPT: readonly string[] = FILE_LAYERS.filter(
	(layer) =>
		layer.owner === "repository" && isWithin(layer.fileName, DEVHUB_FOLDER),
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

/**
 * Make `<root>/<folder>`, a folder of DevHub's in `<root>/.devhub`, with the
 * `.gitignore` there; its path. Throws, with why, when it cannot be made or
 * leads out of `root`: the caller says it where it says its own failure.
 */
export function prepareDevhubFolder(root: string, folder: string): string {
	const real = realpathSync(root);
	let made = root;
	for (const part of folder.split("/")) {
		made = join(made, part);
		makeInside(made, root, real);
		if (part !== DEVHUB_FOLDER) continue;
		try {
			writeFileSync(
				join(root, DEVHUB_FOLDER_IGNORE),
				devhubFolderIgnoreText(),
				{ flag: "wx" },
			);
		} catch (error: unknown) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
	return made;
}

/** The folder `path`, made when it is not there, once it is seen to be inside `realRoot`. */
function makeInside(path: string, root: string, realRoot: string): void {
	const leads = whereReally(path);
	if (leads !== undefined && isWithin(leads, realRoot)) {
		mkdirSync(leads, { recursive: true });
		return;
	}
	const name = relative(root, path);
	throw new Refusal(
		`${name} はワークスペースのフォルダの外 (${leads ?? "ない場所"}) を指すリンクなので、そこには書きません。リンクを消すと、DevHub が ${name} を普通のフォルダとして作ります。`,
	);
}
