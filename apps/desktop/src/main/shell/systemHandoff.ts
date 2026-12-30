/**
 * Everything DevHub hands to the system, and everything Chromium asks to hand
 * it, in one place (`docs/browser.md`, "Handed to the system"). A launch with
 * neither a line of `openOutside` nor one of a held session, and no navigation
 * said, was not DevHub's or its Chromium's.
 */

import { stat } from "node:fs/promises";
import { electron } from "../electron.js";
import { failureText, plainReason } from "../../model/failure.js";
import { fileManager } from "../../model/machineName.js";
import { Refusal } from "../../model/refusal.js";
import { pageNavigable } from "../browser/policy.js";
import {
	wrapPermissions,
	type CheckHandler,
	type RequestHandler,
} from "../permissionHandlers.js";

export interface SystemHandoff {
	readonly kind: "opened" | "refused";
	readonly url: string;
	/** Who opened it, or the page and frame that asked. */
	readonly by: string;
}

let witness: ((handoff: SystemHandoff) => void) | undefined;
/** Before there was a witness: told to it the moment it is set. */
const early: SystemHandoff[] = [];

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

/** Linux's opener says nothing of a path that is not there. */
async function missing(path: string): Promise<string | undefined> {
	try {
		await stat(path);
		return undefined;
	} catch (error) {
		return plainReason(failureText(error));
	}
}

export async function openWithSystem(path: string): Promise<void> {
	const why = (await missing(path)) ?? (await electron.shell.openPath(path));
	if (why === "") return;
	throw new Refusal(
		`${path}: ${why}`,
		`${path} を開けませんでした（${why}）。${fileManager("で確かめてください。", "残っているか、開けるアプリがあるかを")}`,
	);
}

export function openOutside(url: string, by: string): Promise<void> {
	said({ kind: "opened", url, by });
	return electron.shell.openExternal(url);
}

const held = new WeakSet<Electron.Session>();

function pageOf(contents: Electron.WebContents | null): string {
	if (contents === null || contents.isDestroyed()) return "no page";
	return `contents ${String(contents.id)}, ${contents.getURL() || "(no URL yet)"}`;
}

/**
 * Hold `session` to the rule: whatever handler is set from now on,
 * `openExternal` is said and refused; every other permission is the handler's
 * to answer, and refused while there is none.
 */
export function holdSession(session: Electron.Session): void {
	if (held.has(session)) return;
	held.add(session);
	const where = session.storagePath ?? "in memory";
	const wrapRequest = (handler: RequestHandler): RequestHandler => {
		return (contents, permission, callback, details) => {
			if (permission === "openExternal") {
				const asked =
					details as Partial<Electron.OpenExternalPermissionRequest>;
				said({
					kind: "refused",
					url: asked.externalURL ?? "(no URL)",
					by: `Chromium's own launch: ${pageOf(contents)}; frame ${asked.requestingUrl ?? "?"}${asked.isMainFrame === false ? " (a subframe)" : ""}; session ${where}`,
				});
				// The handler asks the person; whatever it answers, Chromium launches
				// nothing.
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
	wrapPermissions(session, wrapRequest, wrapCheck);
	session.setPermissionRequestHandler(null);
	session.setPermissionCheckHandler(null);
}

/** Called before `ready`, so that no session can load a page before it is held. */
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

/** `undefined`: not a navigation to another app's scheme. */
export function navigationLine(
	navigation: Pick<
		Electron.WebContentsDidStartNavigationEventParams,
		"url" | "isMainFrame" | "isSameDocument"
	> & { readonly frameUrl?: string; readonly initiator?: string },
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
