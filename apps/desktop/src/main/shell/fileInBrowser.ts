/**
 * 内蔵ブラウザで開く / システムブラウザで開く on a local HTML file (`docs/browser.md`, "Only a file
 * the person trusts").
 *
 * The link menus do not offer these for a file on another machine, and a call
 * that comes anyway (the command line in an SSH Workspace's Editor) is refused
 * here.
 *
 * This is the one grant of a `file:` load (`browser/localFiles.ts`).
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
import { TRUST_THE_FOLDER } from "../../model/trust.js";
import {
	BROWSER_OPENER_LABELS,
	isHtmlFile,
	type BrowserOpener,
	ONLY_HTML,
} from "../../model/fileOpeners.js";
import { unreadable } from "./folderThere.js";
import { localRuntime } from "../runtime/registry.js";
import { isAbsolutePath } from "../../model/pathNames.js";

export interface FileInBrowserPorts {
	readonly kindOf: typeof localKindOf;
	/** The folder of the Workspace it is opened from, on this Mac. */
	readonly folder: string | undefined;
	readonly trusted: GitTrust["trusted"];
	/** Rejects when the path is not there. */
	readonly realpath?: (path: string) => Promise<string>;
	/** In the profile of the folder at real path `root`. */
	readonly openInBuiltin: (url: string, root: string) => Promise<void>;
	readonly openExternal: (url: string) => Promise<void>;
}

function notOpened(detail: string): NamedFailure {
	return namedFailureAt("file_not_opened", detail);
}

export function outsideFolder(path: string, folder: string): string {
	return `${path} はワークスペースのフォルダ（${folder}）の外にあるため、ブラウザでは開きません。ブラウザで開けるのは、信頼したフォルダの中のファイルだけです。`;
}

export function folderNotTrusted(folder: string): string {
	return `${folder} は信頼されていないため、その中のファイルはブラウザで開きません。${TRUST_THE_FOLDER}してから開いてください。`;
}

export const NO_FOLDER =
	"このファイルを開くワークスペースのフォルダがないため、ブラウザでは開きません。";

export const NOT_ON_THIS_MACHINE =
	"このファイルは別のマシンにあるため、ブラウザでは開けません。エディタで開いてください。";

/** `path` is absolute, on this Mac. */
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
			`${path} は HTML ファイルではありません。${BROWSER_OPENER_LABELS[where]}${ONLY_HTML}。`,
		);
	const kind = await ports.kindOf(path);
	if (kind !== "file")
		throw kind === "directory"
			? folderNotFile(path)
			: fileNotFound(path, "このマシンにそのファイルはありません。");
	const resolve = ports.realpath ?? realpath;
	if (ports.folder === undefined) throw notOpened(NO_FOLDER);
	const real = await resolve(path);
	// A link named `.html` may point at anything else (a `.command`, an app).
	if (!isHtmlFile(real))
		throw notOpened(
			`${path} は HTML ファイルではないもの（${real}）を指しています。${BROWSER_OPENER_LABELS[where]}${ONLY_HTML}。`,
		);
	const root = await resolve(ports.folder);
	if (!isWithin(real, root)) throw notOpened(outsideFolder(path, ports.folder));
	if (!(await ports.trusted(ports.folder)))
		throw notOpened(folderNotTrusted(ports.folder));
	const url = pathToFileURL(real).href;
	if (where === "builtin") await ports.openInBuiltin(url, root);
	else await ports.openExternal(url);
}

/** A file that cannot be looked at is said as that, never as not there. */
export async function localKindOf(path: string): Promise<FileKind> {
	try {
		return await localRuntime().stat(path);
	} catch (error: unknown) {
		// One macOS refuses is said besides (`privacyRefusals.ts`).
		privacyRefusals.saw("browser_file", error, path);
		throw unreadable(path, error);
	}
}
