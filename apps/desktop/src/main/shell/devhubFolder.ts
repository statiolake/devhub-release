/**
 * The Workspace's `.devhub/` folder made ready for DevHub's own files
 * (`model/devhubFolder.ts`): the folder, and its `.gitignore` when it has
 * none. A `.gitignore` already there (the repository's own, or one written
 * before) is left as it is. Every writer of DevHub's own files there goes
 * through this first (an Agent's downloads, `BrowserHost.downloadHooks`;
 * the files dropped on an Agent's tab, `EditorHost.copyDropped`). The
 * Workspace is on this Mac for both.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	DEVHUB_FOLDER,
	DEVHUB_FOLDER_IGNORE,
	devhubFolderIgnoreText,
} from "../../model/devhubFolder.js";

/**
 * Make `<root>/.devhub` with its `.gitignore`. Throws, with why, when
 * either cannot be made: the caller says it where it says its own failure.
 */
export function prepareDevhubFolder(root: string): void {
	mkdirSync(join(root, DEVHUB_FOLDER), { recursive: true });
	try {
		writeFileSync(join(root, DEVHUB_FOLDER_IGNORE), devhubFolderIgnoreText(), {
			flag: "wx",
		});
	} catch (error: unknown) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
		throw error;
	}
}
