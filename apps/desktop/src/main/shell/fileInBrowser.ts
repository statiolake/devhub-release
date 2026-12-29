/**
 * 内蔵ブラウザで開く / システムブラウザで開く on a local HTML file
 * (`model/fileOpeners.ts`, `docs/browser.md` "A local HTML file"): the
 * check main makes before either, and which port each goes to.
 *
 * Only a file on this Mac: neither DevHub's browser nor the system browser
 * can load a file on another machine, so the link menus do not offer these
 * there and a call that comes anyway (the command line in an SSH Workspace's
 * Editor) is refused, saying why. The file is looked at here, so a link to
 * a file that has gone since it was drawn is said as gone, not opened as
 * an error page.
 *
 * Only a file the person trusts: a page is code, and a local one can read
 * what is beside it. The file's real path (symlinks and `..` resolved) must
 * be inside the real path of the folder of the Workspace it is opened from,
 * and that folder trusted as an Agent's is (`trust/folderTrust.ts`, Settings
 * ▸ Trust). Anything else is refused with why, which the person reads where
 * they asked; nothing is trusted here. This is the one grant of a `file:`
 * load (`browser/localFiles.ts`): the page opens in that folder's own
 * profile, which serves files inside the folder only.
 */

import type { GitTrust } from "./git.js";
import { namedFailureAt } from "../../model/failure.js";
import type { FileKind } from "../runtime/runtime.js";
import { realpath } from "node:fs/promises";
import { privacyRefusals } from "./privacyRefusals.js";
import { pathToFileURL } from "node:url";
import {
	folderNotFile,
	fileNotFound,
	NamedFailure,
} from "../../model/failure.js";
import { isWithin } from "../../model/pathWithin.js";
import { TEXT_FILES } from "../../model/figures.js";
import { settingsPath } from "../../model/menuPath.js";
import {
	BROWSER_OPENER_LABELS,
	isHtmlFile,
	type BrowserOpener,
} from "../../model/fileOpeners.js";
import { unreadable } from "./folderThere.js";
import { localRuntime } from "../runtime/registry.js";
import { isAbsolutePath } from "../../model/pathNames.js";

const ONLY_HTML = `のは ${TEXT_FILES.html.join(" / ")} のファイルだけです。`;

export interface FileInBrowserPorts {
	/** Whether `path` on this Mac is a file, a folder, or nothing. */
	readonly kindOf: typeof localKindOf;
	/**
	 * The folder of the Workspace it is opened from, on this Mac; `undefined`
	 * when there is none.
	 */
	readonly folder: string | undefined;
	/** Whether the person trusts `folder` (`FolderTrust.trusted`). */
	readonly trusted: GitTrust["trusted"];
	/** A path's real path; rejects when it is not there. */
	readonly realpath?: (path: string) => Promise<string>;
	/**
	 * The Workspace's browser on screen, `url` in front in it, in the
	 * profile of the folder at real path `root`.
	 */
	readonly openInBuiltin: (url: string, root: string) => Promise<void>;
	/** `url` handed to the system (`shell.openExternal`). */
	readonly openExternal: (url: string) => Promise<void>;
}

/** A file not opened in a browser, named, with why (`detail`). */
function notOpened(detail: string): NamedFailure {
	return namedFailureAt("file_not_opened", detail);
}

/** Why a file outside the Workspace's folder is not opened in a browser. */
export function outsideFolder(path: string, folder: string): string {
	return `${path} はワークスペースのフォルダ（${folder}）の外にあるため、ブラウザでは開きません。ブラウザで開けるのは、信頼したフォルダの中のファイルだけです。`;
}

/** Why a file in a folder not trusted is not opened in a browser. */
export function folderNotTrusted(folder: string): string {
	return `${folder} は信頼されていないため、その中のファイルはブラウザで開きません。${settingsPath("Trust")} でフォルダを信頼してから開いてください。`;
}

/** Why a file of no Workspace's folder is not opened in a browser. */
export const NO_FOLDER =
	"このファイルを開くワークスペースのフォルダがないため、ブラウザでは開きません。";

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
	if (!onThisMachine) throw notOpened(NOT_ON_THIS_MACHINE);
	if (!isAbsolutePath(path))
		throw new Error(`${path} is not an absolute path to open in a browser`);
	if (!isHtmlFile(path))
		throw notOpened(
			`${path} は HTML ファイルではありません。${BROWSER_OPENER_LABELS[where]}${ONLY_HTML}`,
		);
	const kind = await ports.kindOf(path);
	if (kind !== "file")
		throw kind === "directory"
			? folderNotFile(path)
			: fileNotFound(path, "このマシンにそのファイルはありません。");
	const resolve = ports.realpath ?? realpath;
	if (ports.folder === undefined) throw notOpened(NO_FOLDER);
	const real = await resolve(path);
	// What is opened is the real file: a link named `.html` to anything else
	// (a `.command`, an app) is not an HTML file.
	if (!isHtmlFile(real))
		throw notOpened(
			`${path} は HTML ファイルではないもの（${real}）を指しています。${BROWSER_OPENER_LABELS[where]}${ONLY_HTML}`,
		);
	const root = await resolve(ports.folder);
	if (!isWithin(real, root)) throw notOpened(outsideFolder(path, ports.folder));
	if (!(await ports.trusted(ports.folder)))
		throw notOpened(folderNotTrusted(ports.folder));
	const url = pathToFileURL(real).href;
	if (where === "builtin") await ports.openInBuiltin(url, root);
	else await ports.openExternal(url);
}

/**
 * `kindOf` on this Mac's file system. A file that cannot be looked at is said
 * as that, never as not there.
 */
export async function localKindOf(path: string): Promise<FileKind> {
	try {
		return await localRuntime().stat(path);
	} catch (error: unknown) {
		// One macOS refuses is said besides (`privacyRefusals.ts`).
		privacyRefusals.saw("browser_file", error, path);
		throw unreadable(path, error);
	}
}
