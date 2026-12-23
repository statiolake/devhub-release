/**
 * Everything DevHub hands to the system — a URL another app or the system
 * browser opens — and everything Chromium asks to hand it, in one place
 * (`docs/browser.md`, "Handed to the system").
 *
 * - `openOutside` is the one call that opens a URL outside DevHub
 *   (`shell.openExternal`): every road (the yes to a page's link to another
 *   app, システムブラウザで開く, a `mailto:` click, an extension's
 *   `browser.open`, a notice's button) names itself (`by`), and each is said
 *   on the log and on screen, so whatever opens an app is seen with the road
 *   it took.
 * - `openWithSystem` is the one call that opens a file or a folder with the
 *   system's own app for it (`shell.openPath`).
 * - `holdEverySession` is installed on every Electron session at its
 *   creation, before any page can load in it: Chromium's own launch of
 *   another app (the `openExternal` permission, asked on the navigating
 *   page's session) is refused there whatever handler the session is given
 *   later, or none — Electron grants every permission of a session without
 *   one — and each such ask is said with the page and frame it came from.
 *   The handler a profile sets (`browser/session.ts`) still hears it, to hand
 *   the link to the person's question.
 * - `holdEverySession` also says every navigation of any page of the process,
 *   in any frame, browser- or page-started, to another app's scheme, as it
 *   starts: so a launch with neither line above is known to have come from
 *   no navigation DevHub's Chromium made, and one from a page that is
 *   no tab (no guard of a tab's heard it) is seen with its page.
 */

import { stat } from "node:fs/promises";
import { electron } from "../electron.js";
import { failureText, plainReason } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import { pageNavigable } from "../browser/policy.js";

/** One thing handed (or asked to be handed) to the system, as said. */
export interface SystemHandoff {
	/** `opened`: DevHub handed `url` to the system; `refused`: Chromium asked to and was refused. */
	readonly kind: "opened" | "refused";
	readonly url: string;
	/** The road: who opened it, or the page and frame that asked. */
	readonly by: string;
}

/** Who is told of each handoff, on screen; set once the app can draw a notice. */
let witness: ((handoff: SystemHandoff) => void) | undefined;
/** Handoffs before there was a witness, told to it the moment it is set. */
const early: SystemHandoff[] = [];

/** Say every handoff on screen from now on (and those before, at once). */
export function setHandoffWitness(
	tell: (handoff: SystemHandoff) => void,
): void {
	witness = tell;
	for (const one of early.splice(0)) tell(one);
}

function said(handoff: SystemHandoff): void {
	const line = `[devhub] handoff: ${handoff.kind === "opened" ? "opened" : "Chromium asked to open, refused:"} ${handoff.url} (${handoff.by})`;
	if (handoff.kind === "opened") console.log(line);
	else console.warn(line);
	if (witness === undefined) early.push(handoff);
	else witness(handoff);
}

/** Why `path` cannot be reached: Linux's opener says nothing of one that is not there. */
async function missing(path: string): Promise<string | undefined> {
	try {
		await stat(path);
		return undefined;
	} catch (error) {
		return plainReason(failureText(error));
	}
}

/**
 * Open the file or folder `path` in whatever the system opens it with
 * (`shell.openPath`): the one call that does. One the system would not open
 * is refused with its path and why.
 */
export async function openWithSystem(path: string): Promise<void> {
	const why = (await missing(path)) ?? (await electron.shell.openPath(path));
	if (why === "") return;
	throw new Refusal(
		`${path}: ${why}`,
		`${path} を開けませんでした（${why}）。残っているか、開けるアプリがあるかをファイルマネージャーで確かめてください。`,
	);
}

/** Open `url` outside DevHub, by the system (`shell.openExternal`): the one call that does. */
export function openOutside(url: string, by: string): Promise<void> {
	said({ kind: "opened", url, by });
	return electron.shell.openExternal(url);
}

export type RequestHandler = Parameters<
	Electron.Session["setPermissionRequestHandler"]
>[0];
export type CheckHandler = Parameters<
	Electron.Session["setPermissionCheckHandler"]
>[0];

const held = new WeakSet<Electron.Session>();

function pageOf(contents: Electron.WebContents | null): string {
	if (contents === null || contents.isDestroyed()) return "no page";
	return `contents ${String(contents.id)}, ${contents.getURL() || "(no URL yet)"}`;
}

/**
 * Hold `session` to the rule above: its setters wrapped so every handler set
 * from now on (and the none it has now) refuses `openExternal`, after the
 * ask is said; every other permission is the handler's to answer, and
 * refused while it has none. Idempotent.
 */
export function holdSession(session: Electron.Session): void {
	if (held.has(session)) return;
	held.add(session);
	const setRequest = session.setPermissionRequestHandler.bind(session);
	const setCheck = session.setPermissionCheckHandler.bind(session);
	const where = session.storagePath ?? "in memory";
	const wrapRequest = (handler: RequestHandler): RequestHandler => {
		return (contents, permission, callback, details) => {
			if (permission === "openExternal") {
				const asked = details as {
					externalURL?: string;
					requestingUrl?: string;
					isMainFrame?: boolean;
				};
				said({
					kind: "refused",
					url: asked.externalURL ?? "(no URL)",
					by: `Chromium's own launch: ${pageOf(contents)}; frame ${asked.requestingUrl ?? "?"}${asked.isMainFrame === false ? " (a subframe)" : ""}; session ${where}`,
				});
				// The profile's handler asks the person (`handlePermissions`);
				// whatever it answers, Chromium launches nothing.
				if (handler !== null)
					handler(contents, permission, () => callback(false), details);
				else callback(false);
				return;
			}
			if (handler === null) callback(false);
			else handler(contents, permission, callback, details);
		};
	};
	const wrapCheck = (handler: CheckHandler): CheckHandler => {
		return (contents, permission, origin, details) =>
			permission !== "openExternal" &&
			handler !== null &&
			handler(contents, permission, origin, details);
	};
	session.setPermissionRequestHandler = (handler) => {
		setRequest(wrapRequest(handler));
	};
	session.setPermissionCheckHandler = (handler) => {
		setCheck(wrapCheck(handler));
	};
	session.setPermissionRequestHandler(null);
	session.setPermissionCheckHandler(null);
}

/**
 * Hold every session DevHub's process makes, at its creation
 * (`session-created`), and the default one: called before `ready`, so no
 * session can load a page before it is held. Every page made from then on
 * (`web-contents-created`) has its navigations to another app said.
 */
export function holdEverySession(app: Electron.App): void {
	app.on("session-created", (session) => {
		holdSession(session);
	});
	app.on("web-contents-created", (_event, contents) => {
		watchContents(contents);
	});
	app.once("ready", () => {
		holdSession(electron.session.defaultSession);
	});
}

/**
 * The line said when a navigation of `contents` to another app's scheme
 * starts (`holdEverySession`); `undefined` for every other one. A
 * page whose session is not held is the anomaly: Electron would let
 * Chromium launch the app, unsaid.
 */
export function navigationLine(
	navigation: {
		readonly url: string;
		readonly isMainFrame: boolean;
		readonly isSameDocument: boolean;
		readonly frameUrl?: string;
		readonly initiator?: string;
	},
	page: string,
	sessionHeld: boolean,
): string | undefined {
	if (navigation.isSameDocument) return undefined;
	if (pageNavigable(navigation.url) !== "external") return undefined;
	const frame = navigation.isMainFrame
		? "the main frame"
		: `a subframe (${navigation.frameUrl ?? "?"})`;
	const by =
		navigation.initiator === undefined
			? "with no initiating frame (the browser's, or one gone)"
			: `started by the page ${navigation.initiator || "(opaque origin)"}`;
	return `[devhub] handoff: a navigation to ${navigation.url} starts in ${page}, ${frame}, ${by}${sessionHeld ? "" : "; its session is NOT held: Chromium would launch the app unasked"}`;
}

function watchContents(contents: Electron.WebContents): void {
	contents.on("did-start-navigation", (details) => {
		const { frame, initiator } = details;
		const sessionHeld = held.has(contents.session);
		const line = navigationLine(
			{
				url: details.url,
				isMainFrame: details.isMainFrame,
				isSameDocument: details.isSameDocument,
				...(frame === null || frame.isDestroyed()
					? {}
					: { frameUrl: frame.url }),
				...(initiator === undefined ||
				initiator === null ||
				initiator.isDestroyed()
					? {}
					: { initiator: initiator.origin }),
			},
			`${pageOf(contents)} (${contents.getType()})`,
			sessionHeld,
		);
		if (line === undefined) return;
		if (sessionHeld) console.log(line);
		else console.error(line);
	});
}
