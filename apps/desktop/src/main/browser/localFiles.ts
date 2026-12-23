/**
 * A local file (`file:`) in DevHub's browser, in one place
 * (`docs/browser.md`, "A local HTML file").
 *
 * No page loads a `file:` URL — its address, a frame, a picture, a script,
 * a redirect, a popup, an Agent's navigation — unless main granted that
 * load. It is held where every load goes through, the profile's own
 * handling of the scheme (`protocol.handle("file")` on each browser
 * session), so no road around it is left open: a navigation from the page,
 * one from the debugger (which no `will-navigate` hears), a frame's source.
 *
 * - **Every browser profile refuses `file:`** (`refuseFiles`): the kept one
 *   the person signs in with, and every secret container's.
 * - **The one grant is 内蔵ブラウザで開く** (`shell/fileInBrowser.ts`): the
 *   person's own command on an HTML file in a Workspace's folder that they
 *   trust (`trust/folderTrust.ts`, the same trust an Agent starts under).
 *   The page opens in a profile of its own for that folder (`localProfile`),
 *   in memory, never the signed-in one, so it sees no sign-in's cookies.
 * - **That profile serves `file:` inside its folder only** (`serveFolder`):
 *   each load's path is resolved (symlinks, `..`) and must be inside the
 *   folder's own real path; anything else is refused, as everywhere.
 */

import { contentTypeOf } from "../contentTypes.js";
import { privacyRefusals } from "../shell/privacyRefusals.js";
import { createHash } from "node:crypto";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isWithin } from "../../model/pathWithin.js";

/** The partitions of local folders' profiles start so; in memory (not `persist:`). */
export const LOCAL_PARTITION_PREFIX = "devhub-local-";

/** The profile of the folder at real path `root`: one per folder. */
export function localPartition(root: string): string {
	const hash = createHash("sha256").update(root).digest("hex").slice(0, 24);
	return `${LOCAL_PARTITION_PREFIX}${hash}`;
}

/** What a refused load is answered with: the page says why. */
function refused(why: string): Response {
	return new Response(`DevHub refused this file: ${why}\n`, {
		status: 403,
		headers: { "content-type": "text/plain; charset=utf-8" },
	});
}

/**
 * The profiles whose `file:` is decided already. A session is its
 * partition's for the whole run, and a scheme is handled once in it.
 */
const decided = new WeakMap<Electron.Session, string>();

/** Decide `file:` in `session` once, as `how` says; deciding it otherwise is a fault. */
function decide(
	session: Electron.Session,
	how: string,
	handler: (request: Request) => Response | Promise<Response>,
): void {
	const before = decided.get(session);
	if (before === how) return;
	if (before !== undefined)
		throw new Error(
			`a browser profile's file: is ${before} already, not ${how}`,
		);
	session.protocol.handle("file", handler);
	decided.set(session, how);
}

/** Every `file:` load in `session` is refused. */
export function refuseFiles(session: Electron.Session): void {
	decide(session, "refused", () =>
		refused(
			"a page in DevHub's browser opens a local file only from 内蔵ブラウザで開く, in a trusted folder.",
		),
	);
}

/**
 * The real path of the file `url` names, when it is inside `root` (a real
 * path); `undefined` when it is not, or is not there. The one check of a
 * load's reach.
 */
export async function fileInside(
	url: string,
	root: string,
	resolve: (path: string) => Promise<string> = realpath,
): Promise<string | undefined> {
	let path: string;
	try {
		const parsed = new URL(url);
		if (
			parsed.protocol !== "file:" ||
			(parsed.host !== "" && parsed.host !== "localhost")
		)
			return undefined;
		path = fileURLToPath(parsed);
	} catch {
		return undefined;
	}
	let real: string;
	try {
		real = await resolve(path);
	} catch {
		return undefined;
	}
	return isWithin(real, root) ? real : undefined;
}

/** The content types a local page's files are served with, by extension. */
/**
 * The bytes of the file `url` names, when it is inside `root` (a real path)
 * as it is opened: the path resolved, the file opened once, and the opened
 * file checked to be the one at the path resolved again (its device and
 * inode), still inside `root`. A component swapped for a symlink between
 * the check and the read (something writing in the folder, an Agent) is
 * caught by the second look, and what is served is what was opened.
 * `undefined` for anything else.
 */
export async function readInside(
	url: string,
	root: string,
): Promise<{ readonly path: string; readonly bytes: Buffer } | undefined> {
	const real = await fileInside(url, root);
	if (real === undefined) return undefined;
	let handle: FileHandle;
	try {
		handle = await open(real, "r");
	} catch (error: unknown) {
		// Refused as anything unreadable is; one macOS refuses is said
		// besides (`privacyRefusals.ts`).
		privacyRefusals.saw("browser_file", error, real);
		return undefined;
	}
	try {
		const opened = await handle.stat();
		if (!opened.isFile()) return undefined;
		const again = await fileInside(pathToFileURL(real).href, root);
		if (again === undefined) return undefined;
		const there = await stat(again);
		if (there.dev !== opened.dev || there.ino !== opened.ino) return undefined;
		return { path: again, bytes: await handle.readFile() };
	} catch {
		return undefined;
	} finally {
		await handle.close();
	}
}

/**
 * `session` serves `file:` inside the folder at real path `root`
 * (`readInside`), and refuses everything else.
 */
export function serveFolder(session: Electron.Session, root: string): void {
	decide(session, `served inside ${root}`, async (request) => {
		const file = await readInside(request.url, root);
		if (file === undefined)
			return refused(
				`only files inside ${root} open in this page, and this one is not one of them (or is not there).`,
			);
		return new Response(new Uint8Array(file.bytes), {
			headers: {
				"content-type": contentTypeOf(file.path) ?? "application/octet-stream",
			},
		});
	});
}
