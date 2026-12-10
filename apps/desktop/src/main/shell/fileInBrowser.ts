/**
 * 内蔵ブラウザで開く / システムブラウザで開く on a local HTML file
 * (`model/fileOpeners.ts`, `docs/browser.md` "A local HTML file"): the
 * check main makes before either, and which port each goes to.
 *
 * Only a file on this Mac: neither DevHub's browser nor the system browser
 * can load a file on another machine, so the link menus do not offer these
 * there and a call that comes anyway (the palette in an SSH Workspace's
 * Editor) is refused, saying why. The file is looked at here, so a link to
 * a file that has gone since it was drawn is said as gone, not opened as
 * an error page.
 */

import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { fileNotFound } from "../../model/wire.js";
import {
	BROWSER_OPENER_LABELS,
	isHtmlFile,
	type BrowserOpener,
} from "../../model/fileOpeners.js";

export interface FileInBrowserPorts {
	/** Whether `path` on this Mac is a file, a folder, or nothing. */
	readonly kindOf: (path: string) => Promise<"file" | "directory" | "none">;
	/** The Workspace's browser on screen, `url` in front in it. */
	readonly openInBuiltin: (url: string) => Promise<void>;
	/** `url` handed to the system (`shell.openExternal`). */
	readonly openExternal: (url: string) => Promise<void>;
}

/** Why a file on another machine is not opened in a browser. */
export const NOT_ON_THIS_MACHINE =
	"このファイルは別のマシンにあるため、ブラウザでは開けません。エディタで開いてください。";

/**
 * Open the HTML file `path` (absolute, on this Mac) with `where`. Rejects,
 * with the reason, when it is not one.
 */
export async function openFileInBrowser(
	path: string,
	where: BrowserOpener,
	onThisMachine: boolean,
	ports: FileInBrowserPorts,
): Promise<void> {
	if (!onThisMachine) throw new Error(NOT_ON_THIS_MACHINE);
	if (!isAbsolute(path))
		throw new Error(`${path} is not an absolute path to open in a browser`);
	if (!isHtmlFile(path))
		throw new Error(
			`${path} は HTML ファイルではありません。${BROWSER_OPENER_LABELS[where]}のは .html / .htm のファイルだけです。`,
		);
	const kind = await ports.kindOf(path);
	if (kind !== "file")
		throw fileNotFound(
			path,
			kind === "directory"
				? `${path} はフォルダです。開けるファイルではありません。`
				: "このマシンにそのファイルはありません。",
		);
	const url = pathToFileURL(path).href;
	if (where === "builtin") await ports.openInBuiltin(url);
	else await ports.openExternal(url);
}

/** `kindOf` on this Mac's file system. */
export async function localKindOf(
	path: string,
): Promise<"file" | "directory" | "none"> {
	try {
		const found = await stat(path);
		return found.isDirectory() ? "directory" : "file";
	} catch {
		return "none";
	}
}
