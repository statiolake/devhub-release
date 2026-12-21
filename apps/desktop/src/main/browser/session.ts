/**
 * DevHub's browser profile: one persistent partition, `persist:devhub-browser`,
 * configured once (`docs/browser.md`, "The session model").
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

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { electron } from "../electron.js";
import { refuseFiles } from "./localFiles.js";

// Downloading is a site's permission (`DOWNLOAD_PERMISSION`): asked of the
// person in the pane (今回だけ許可 / このサイトを常に許可 / 許可しない)
// and, said for good, kept per site with the others (`browser.json`'s
// `permissions`).

export const BROWSER_PARTITION = "persist:devhub-browser";

/**
 * Granted without asking: they give a page nothing of the person's.
 * `storage-access` and `top-level-storage-access` (the Storage Access API, a
 * sign-in or SSO frame asking for its own cookies) only let an embedded site
 * use its own cookies in the person's own profile — sign-in flows need it,
 * and asking each time added nothing (`docs/browser.md`, "Permissions").
 */
const GRANTED = new Set([
	"clipboard-sanitized-write",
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
 * A profile's permissions: the fixed answers above, then what the person
 * said for good (`remembered`), then the person asked. The kept profile and
 * every incognito one are set up the same way.
 *
 * `openExternal` is Chromium launching another app by itself, for a
 * navigation to its scheme that no guard of the tab's stopped. It is never
 * Chromium's to do: refused, and the link handed to `outside`, the one road
 * on which the person is asked and the app opened from their yes only
 * (`WorkspaceBrowserImpl.handOut`).
 */
export function handlePermissions(
	session: Electron.Session,
	ask: (
		contents: Electron.WebContents,
		permission: string,
		origin: string,
	) => Promise<boolean>,
	remembered: (origin: string, permission: string) => boolean | undefined,
	outside: (contents: Electron.WebContents, url: string) => void,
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
			if (fixed !== undefined) return callback(fixed);
			const origin = originOf(details.requestingUrl ?? contents.getURL());
			const said = remembered(origin, permission);
			if (said !== undefined) return callback(said);
			ask(contents, permission, origin).then(callback, () => callback(false));
		},
	);
	session.setPermissionCheckHandler(
		(_contents, permission, requestingOrigin) =>
			permissionWithoutAsking(permission) ??
			remembered(originOf(requestingOrigin), permission) === true,
	);
}
/** Refused without asking, with why in `docs/browser.md`. */
const REFUSED = new Set(["notifications", "fullscreen", "openExternal"]);

/** What the profile asks of whoever draws the panes. */
export interface BrowserSessionHooks {
	/**
	 * Ask the person, in the pane of the tab that asked, whether `origin` may
	 * use `permission`. Answers `true` to allow.
	 */
	askPermission(
		contents: Electron.WebContents,
		permission: string,
		origin: string,
	): Promise<boolean>;
	/** What the person said for this site before, if they said it for good. */
	rememberedPermission(origin: string, permission: string): boolean | undefined;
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
	for (const url of [pageUrl, fileUrl]) {
		try {
			const parsed = new URL(url);
			if (parsed.protocol === "http:" || parsed.protocol === "https:")
				return parsed.origin;
		} catch {
			// Not a URL: the next one, or none.
		}
	}
	return undefined;
}

/** Why a download did not start because the person did not allow it. */
export function downloadRefusal(site: string | undefined): string {
	return site === undefined
		? "マスターがこのダウンロードを許可しなかった"
		: `マスターが ${new URL(site).host} からのダウンロードを許可しなかった`;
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
 * paused there: resumed on a yes, cancelled (its partial file gone with
 * it) on a no.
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
				item.getFilename() || "download",
				`the download folder could not be made: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
			return;
		}
		const path = uniquePath(folder, item.getFilename() || "download");
		item.setSavePath(path);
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
			hooks.started(contents, item, path);
			return;
		}
		if (allowed === false) {
			item.cancel();
			hooks.started(contents, item, path, refusal);
			return;
		}
		item.pause();
		// It may end while the person is asked (bytes already there, the
		// tab closed): what is done on the answer goes by how it ended.
		let ended: string | undefined;
		item.once("done", (_done, state) => {
			ended = state;
		});
		const answered = hooks.started(contents, item, path, undefined, true);
		const refuse = (why: string): void => {
			if (ended === undefined) item.cancel();
			// Saved before the answer came: a no leaves nothing behind.
			else if (ended === "completed") rmSync(path, { force: true });
			answered(why);
		};
		allowed.then(
			(yes) => {
				if (!yes) {
					refuse(refusal);
					return;
				}
				answered();
				if (ended === undefined) item.resume();
			},
			(failure: unknown) => {
				refuse(
					`許可を聞けなかった: ${failure instanceof Error ? failure.message : String(failure)}`,
				);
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
		(contents, permission, origin) =>
			hooks.askPermission(contents, permission, origin),
		(origin, permission) => hooks.rememberedPermission(origin, permission),
		(contents, url) => {
			hooks.outside(contents, url);
		},
	);
	saveDownloads(session, hooks.downloads);
	return session;
}

/** Chromium's user agent: Electron's, less the tokens that say Electron and the app. */
export function chromiumUserAgent(userAgent: string): string {
	return userAgent
		.replace(/ Electron\/\S+/u, "")
		.replace(/ (?:DevHub|devhub|@devhub\/desktop)\/\S+/u, "")
		.replace(/\s+/gu, " ")
		.trim();
}

export function originOf(url: string): string {
	try {
		return new URL(url).origin;
	} catch {
		return url;
	}
}

/** A path in `directory` for `name` that is not a file yet: `name (2).ext`, … */
export function uniquePath(directory: string, name: string): string {
	const safe =
		[...basename(name)].filter((char) => char.charCodeAt(0) >= 32).join("") ||
		"download";
	const extension = extname(safe);
	const stem = safe.slice(0, safe.length - extension.length);
	let candidate = join(directory, safe);
	for (let index = 2; existsSync(candidate); index += 1) {
		candidate = join(directory, `${stem} (${String(index)})${extension}`);
	}
	return candidate;
}

/**
 * Whether a URL is one a page may navigate to without asking. The web, a
 * blank page, and data/blob documents inside it. Another scheme is a link
 * out of the browser (`mailto:`, `zoommtg:`) and is the person's to follow;
 * `devhub:` is never followed from a page, since it names places in DevHub.
 */
export function pageNavigable(url: string): "go" | "external" | "never" {
	if (/^(https?|about|data|blob):/iu.test(url)) return "go";
	if (
		/^(devhub|file|chrome|chrome-extension|devtools|javascript|view-source|devhub-app):/iu.test(
			url,
		)
	)
		return "never";
	return "external";
}
