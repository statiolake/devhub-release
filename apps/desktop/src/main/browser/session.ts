/**
 * DevHub's browser profile: one persistent partition, `persist:devhub-browser`,
 * configured once (`docs/browser.md`, "The profile").
 *
 * One profile for every Agent's browser and every tab: the person signs in
 * once and every Agent is signed in. It lives under the DevHub profile's user
 * data, so a second DevHub profile has its own.
 *
 * - **Permissions.** Camera, microphone, geolocation, MIDI, clipboard read,
 *   screen capture and the like are asked of the person in the pane, and
 *   what they answer for a site is kept. An Agent cannot answer one.
 *   Notifications are refused always (attention in DevHub is the Dock), and
 *   fullscreen (the pane is the page's frame).
 * - **Downloads** are saved without a native dialog, never over a file that
 *   is there: where the host says (`saveDownloads`), the same in every
 *   profile, once the person allowed the site's downloads (asked in the
 *   pane, as a permission is: `DOWNLOAD_PERMISSION`).
 * - **The user agent** is Chromium's own, without `Electron/…`.
 */

import { siteHost } from "../../model/browserAddress.js";
import { hasControlCharacter } from "../../model/controlCharacters.js";
import { COPY_PERMISSION } from "../shell/defaultPermissions.js";
import { onOneLine } from "../../model/cutText.js";
import { isTaken } from "../whereReally.js";
import { webAddress } from "../../model/outsideLinks.js";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { failureText } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import {
	CAMERA_PERMISSION,
	MICROPHONE_PERMISSION,
} from "../../model/sitePermissions.js";
import { electron } from "../electron.js";
import { refuseFiles } from "./localFiles.js";
import type { PageQuestions } from "./pageQuestions.js";

// Downloading is a site's permission (`DOWNLOAD_PERMISSION`): asked of the
// person in the pane (`PageQuestions.askPermission`)
// and, said for good, kept per site with the others (`browser.json`'s
// `permissions`).

/** What a download the person is still asked about is named, before a name of its own. */
export const ASKED_PREFIX = ".devhub-asked-";

export const BROWSER_PARTITION = "persist:devhub-browser";

/**
 * Granted without asking, unless it is held back of the page as it is
 * (`said`): they give a page nothing of the person's.
 * `storage-access` and `top-level-storage-access` (the Storage Access API, a
 * sign-in or SSO frame asking for its own cookies) only let an embedded site
 * use its own cookies in the person's own profile — sign-in flows need it,
 * and asking each time added nothing (`docs/browser.md`, "Permissions").
 */
const GRANTED = new Set([
	COPY_PERMISSION,
	"persistent-storage",
	"window-management",
	"keyboardLock",
	"pointerLock",
	"storage-access",
	"top-level-storage-access",
]);

/** What a permission is answered without the person: granted, refused, or theirs to say. */
export function permissionWithoutAsking(
	permission: string,
): boolean | undefined {
	if (GRANTED.has(permission)) return true;
	if (REFUSED.has(permission)) return false;
	return undefined;
}

/**
 * The permissions Chromium's `permission` asks for: `media` is the camera,
 * the microphone or both, as its details say (both, where they do not).
 */
function permissionNames(
	permission: string,
	media: readonly (string | undefined)[],
): readonly string[] {
	if (permission !== "media") return [permission];
	const camera = media.includes("video");
	const microphone = media.includes("audio");
	const both = camera === microphone;
	return [
		...(camera || both ? [CAMERA_PERMISSION] : []),
		...(microphone || both ? [MICROPHONE_PERMISSION] : []),
	];
}

/**
 * A profile's permissions: the fixed answers above, then what the person
 * has said (`said`: for good, or of the page as it is), then the person
 * asked for what they have not. The kept profile and every incognito one are
 * set up the same way.
 *
 * `openExternal` is Chromium launching another app by itself, for a
 * navigation to its scheme that no guard of the tab's stopped. It is never
 * Chromium's to do: refused, and the link handed to `outside`, the one road
 * on which the person is asked and the app opened from their yes only
 * (`WorkspaceBrowserImpl.handOut`).
 */
export function handlePermissions(
	session: Electron.Session,
	ask: BrowserSessionHooks["askPermission"],
	said: (
		contents: Electron.WebContents | null,
		permission: string,
		origin: string,
	) => boolean | undefined,
	outside: BrowserSessionHooks["outside"],
): void {
	session.setPermissionRequestHandler(
		(contents, permission, callback, details) => {
			if (permission === "openExternal") {
				callback(false);
				const url = (details as { externalURL?: string }).externalURL;
				if (url === undefined || url === "")
					console.error(
						"[devhub] browser: Chromium asked to open another app with no URL; refused",
					);
				else outside(contents, url);
				return;
			}
			const fixed = permissionWithoutAsking(permission);
			const origin = originOf(details.requestingUrl ?? contents.getURL());
			if (fixed !== undefined)
				return callback(fixed && said(contents, permission, origin) !== false);
			const names = permissionNames(
				permission,
				(details as Electron.MediaAccessPermissionRequest).mediaTypes ?? [],
			);
			const answers = names.map((one) => said(contents, one, origin));
			if (answers.includes(false)) return callback(false);
			const open = names.filter((_, index) => answers[index] === undefined);
			if (open.length === 0) return callback(true);
			ask(contents, open, origin).then(callback, () => callback(false));
		},
	);
	session.setPermissionCheckHandler(
		(contents, permission, requestingOrigin, details) => {
			const origin = originOf(requestingOrigin);
			const fixed = permissionWithoutAsking(permission);
			if (fixed !== undefined)
				return fixed && said(contents, permission, origin) !== false;
			return permissionNames(permission, [details.mediaType]).every(
				(one) => said(contents, one, origin) === true,
			);
		},
	);
}
/** Refused without asking, with why in `docs/browser.md`. */
const REFUSED = new Set(["notifications", "fullscreen", "openExternal"]);

/** What the profile asks of whoever draws the panes. */
export interface BrowserSessionHooks {
	/**
	 * Ask the person, in the pane of the tab that asked, whether `origin` may
	 * use `permissions`. Answers `true` to allow.
	 */
	askPermission(
		contents: Electron.WebContents,
		permissions: readonly string[],
		origin: string,
	): Promise<boolean>;
	/** What the person said for this site before, if they said it for good. */
	rememberedPermission(origin: string, permission: string): boolean | undefined;
	/** What they said of the page `contents` shows, until it is left. */
	readonly heldPermission: PageQuestions["heldPermission"];
	/**
	 * A page of `contents` goes to another app by a road Chromium would have
	 * launched it on: asked of the person as every such link is
	 * (`handlePermissions`).
	 */
	outside(contents: Electron.WebContents, url: string): void;
	/** Where downloads go and who follows them (`saveDownloads`). */
	readonly downloads: DownloadHooks;
}

/**
 * The site a download is asked about: the page's, where it is on the web
 * — the file itself often comes from another host (a CDN, a `blob:` of the
 * page) that says nothing to the person — else the file's own; undefined
 * when neither is a site, and then nothing is kept for good.
 */
export function downloadSite(
	pageUrl: string,
	fileUrl: string,
): string | undefined {
	return (webAddress(pageUrl) ?? webAddress(fileUrl))?.origin;
}

/** Why a download did not start because the person did not allow it. */
export function downloadRefusal(site: string | undefined): string {
	return site === undefined
		? "マスターがこのダウンロードを許可しなかった"
		: `マスターが ${siteHost(site)} からのダウンロードを許可しなかった`;
}

/** How a download that is saved is followed: told once the person answered. */
export type DownloadAnswered = (failure?: string) => void;

/** What a profile's downloads need of the host. */
export interface DownloadHooks {
	/**
	 * The folder this download of this page is saved in, made ready (its
	 * Workspace's `.devhub/`, `prepareDevhubFolder`); throws, with why,
	 * when it cannot be: the download is cancelled and said.
	 */
	folder(contents: Electron.WebContents, item: Electron.DownloadItem): string;
	/**
	 * Whether the download may go on: the answer kept for its site, or the
	 * person's, asked in the pane (`DOWNLOAD_PERMISSION`). Nobody else
	 * answers it, an Agent least of all.
	 */
	allow(
		contents: Electron.WebContents,
		item: Electron.DownloadItem,
	): boolean | Promise<boolean>;
	/**
	 * A download started, saved at `path`; `failure` when it could not be
	 * (its folder could not be made ready, or the person did not allow
	 * it): it was cancelled, and why is said. `waiting` while the person is
	 * asked: the answer is told through what this returns.
	 */
	started(
		contents: Electron.WebContents,
		item: Electron.DownloadItem,
		path: string,
		failure?: string,
		waiting?: boolean,
	): DownloadAnswered;
}

/**
 * Every download of a profile saved without a native dialog: in the folder
 * the host says, made when it is not there, never over a file, once the
 * person allowed it (`DownloadHooks.allow`). The one handler of every
 * profile, kept, incognito, secret or a folder's: a profile without one
 * would show Chromium's save dialog, which nobody driving the page can
 * answer.
 *
 * The path is set at once — Chromium shows its own dialog for a download
 * left without one — and a download waiting for the person's answer is
 * paused, under a name of DevHub's own (`ASKED_PREFIX`): bytes that came
 * already are not the file the page named until the person says yes. On a
 * yes it goes on and takes its name when it ends; on a no it is cancelled,
 * its file gone with it.
 */
export function saveDownloads(
	session: Electron.Session,
	hooks: DownloadHooks,
): void {
	session.on("will-download", (_event, item, contents) => {
		let folder: string;
		try {
			folder = hooks.folder(contents, item);
			mkdirSync(folder, { recursive: true });
		} catch (failure: unknown) {
			item.cancel();
			hooks.started(
				contents,
				item,
				downloadName(item),
				`保存先のフォルダを用意できなかった: ${failureText(failure)}`,
			);
			return;
		}
		const path = uniquePath(folder, downloadName(item));
		const release = promise(path);
		const refusal = downloadRefusal(
			downloadSite(contents.getURL(), item.getURL()),
		);
		let allowed: boolean | Promise<boolean>;
		try {
			allowed = hooks.allow(contents, item);
		} catch (failure: unknown) {
			allowed = Promise.reject(failure);
		}
		if (allowed === true) {
			item.setSavePath(path);
			item.once("done", release);
			hooks.started(contents, item, path);
			return;
		}
		const asked = join(folder, `${ASKED_PREFIX}${randomUUID()}`);
		item.setSavePath(asked);
		if (allowed === false) {
			item.cancel();
			release();
			hooks.started(contents, item, path, refusal);
			return;
		}
		item.pause();
		// It may end while the person is asked (bytes already there, the
		// tab closed): what is done on the answer goes by how it ended.
		let ended: string | undefined;
		let said = false;
		/** The file whole and allowed: it takes its name, never over a file. */
		const named = (): string | undefined => {
			try {
				if (isTaken(path)) throw new Refusal("同じ名前のファイルができた");
				renameSync(asked, path);
				return undefined;
			} catch (failure: unknown) {
				return `${path} に保存できなかった (${asked} にある): ${failureText(failure)}`;
			} finally {
				release();
			}
		};
		let unnamed: string | undefined;
		item.once("done", (_done, state) => {
			ended = state;
			if (state !== "completed") release();
			if (said && state === "completed") unnamed = named();
			if (unnamed !== undefined) answered(unnamed);
		});
		const answered = hooks.started(contents, item, path, undefined, true);
		const refuse = (why: string): void => {
			if (ended === undefined) item.cancel();
			// Saved before the answer came: a no leaves nothing behind.
			else if (ended === "completed") rmSync(asked, { force: true });
			release();
			answered(why);
		};
		allowed.then(
			(yes) => {
				if (!yes) {
					refuse(refusal);
					return;
				}
				said = true;
				if (ended === "completed") answered(named());
				else answered();
				if (ended === undefined) item.resume();
			},
			(failure: unknown) => {
				refuse(`許可を聞けなかった: ${failureText(failure)}`);
			},
		);
	});
}

/** The profile's session, configured on first use. */
let configured: Electron.Session | undefined;

export function browserSession(hooks: BrowserSessionHooks): Electron.Session {
	if (configured !== undefined) return configured;
	const session = electron.session.fromPartition(BROWSER_PARTITION);
	configured = session;
	session.setUserAgent(chromiumUserAgent(session.getUserAgent()));
	// The signed-in profile opens no local file (`localFiles.ts`).
	refuseFiles(session);
	handlePermissions(
		session,
		(contents, permissions, origin) =>
			hooks.askPermission(contents, permissions, origin),
		(contents, permission, origin) =>
			hooks.rememberedPermission(origin, permission) ??
			(contents === null
				? undefined
				: hooks.heldPermission(contents, permission, origin)),
		(contents, url) => {
			hooks.outside(contents, url);
		},
	);
	saveDownloads(session, hooks.downloads);
	return session;
}

/** Chromium's user agent: Electron's, less the tokens that say Electron and the app. */
export function chromiumUserAgent(userAgent: string): string {
	return onOneLine(
		userAgent
			.replace(/ Electron\/\S+/u, "")
			.replace(/ (?:DevHub|devhub|@devhub\/desktop)\/\S+/u, ""),
	);
}

export function originOf(url: string): string {
	try {
		return new URL(url).origin;
	} catch {
		return url;
	}
}

/**
 * The paths downloads under way are to have, of every profile: none of them
 * need be on disk yet, and two files of one name that come at once are two
 * files. By their name in one case, as a Mac's disk tells names apart.
 */
const promised = new Set<string>();
const promisedAs = (path: string): string => path.normalize().toLowerCase();

/** `path` is a download's until the function this returns is called. */
function promise(path: string): () => void {
	promised.add(promisedAs(path));
	return () => {
		promised.delete(promisedAs(path));
	};
}

/**
 * The most of a page's name for a file that is kept, in bytes: a disk takes
 * 255 for one name (86 letters of Japanese are more), and ` (2)` may follow.
 */
const NAME_BYTES = 240;

/** `text`, its end off where it is over `most` bytes, no character cut in two. */
function cutBytes(text: string, most: number): string {
	const chars = [...text];
	let bytes = Buffer.byteLength(text);
	while (bytes > most) bytes -= Buffer.byteLength(chars.pop() ?? "");
	return chars.join("");
}

/** A path in `directory` for `name` that nothing has yet and no download under way is to have: `name (2).ext`, … */
export function uniquePath(directory: string, name: string): string {
	const safe =
		[...basename(name)].filter((char) => !hasControlCharacter(char)).join("") ||
		"download";
	const extension = cutBytes(extname(safe), NAME_BYTES / 2);
	const stem = cutBytes(
		safe.slice(0, safe.length - extname(safe).length),
		NAME_BYTES - Buffer.byteLength(extension),
	);
	let candidate = join(directory, `${stem}${extension}`);
	for (
		let index = 2;
		isTaken(candidate) || promised.has(promisedAs(candidate));
		index += 1
	) {
		candidate = join(directory, `${stem} (${String(index)})${extension}`);
	}
	return candidate;
}

/** What a download is called: Chromium may know no name for it. */
export function downloadName(item: Electron.DownloadItem): string {
	return item.getFilename() || "download";
}
