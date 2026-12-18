/**
 * Chromium's half of the microphone: the window's document (which draws the
 * Orchestrator's composer and every GUI Agent's) may open it, for audio
 * only, and nothing else changes.
 *
 * macOS granting DevHub the microphone (`voiceIpc.ts`) is not enough: a
 * permission handler on the default session answers for every page in it,
 * and without one that says yes, `getUserMedia` fails with Chromium's bare
 * "Permission denied" even after the system prompt was answered with Allow.
 * Electron keeps one handler of each kind per session, with no way to read
 * the one in place, so the two setters on the default session are wrapped
 * the moment the app is ready, and every handler set after that answers
 * through `allowsAgentsMicrophone` first and its own logic for everything
 * else. A browser's pages are in partitions of their own
 * (`main/browser/pagePolicy.ts`), whose handlers are not these.
 */

import type { Session, WebContents } from "electron";

import { SHELL_ORIGIN } from "../shell/shellPageProtocol.js";

/** The page that dictates: the window's document. */
export const DOCUMENT_URL = `${SHELL_ORIGIN}/index.html`;

function isAgentsPage(url: string | undefined): boolean {
	if (url === undefined) return false;
	return url.split(/[?#]/, 1)[0] === DOCUMENT_URL;
}

/**
 * Whether a permission request is a window's document (where the Agents
 * dictate) asking for the microphone.
 *
 * Only `media`, only audio — a request that also wants the camera, or names
 * no media type at all, is not this, and goes to whatever handler would have
 * answered it anyway.
 */
export function allowsAgentsMicrophoneRequest(
	permission: string,
	details: {
		readonly requestingUrl?: string;
		readonly mediaTypes?: readonly string[];
	},
): boolean {
	if (permission !== "media") return false;
	if (!isAgentsPage(details.requestingUrl)) return false;
	const types = details.mediaTypes ?? [];
	return types.length > 0 && types.every((type) => type === "audio");
}

/** The same for a permission check, which names one media type, and an origin. */
export function allowsAgentsMicrophoneCheck(
	permission: string,
	pageUrl: string | undefined,
	requestingOrigin: string,
	details: { readonly mediaType?: string; readonly requestingUrl?: string },
): boolean {
	if (permission !== "media") return false;
	if (details.mediaType !== "audio") return false;
	if (requestingOrigin !== SHELL_ORIGIN) return false;
	return isAgentsPage(details.requestingUrl ?? pageUrl);
}

type RequestHandler = Parameters<Session["setPermissionRequestHandler"]>[0];
type CheckHandler = Parameters<Session["setPermissionCheckHandler"]>[0];

type PermissionSetters = Pick<
	Session,
	"setPermissionRequestHandler" | "setPermissionCheckHandler"
>;

/**
 * Wrap `session`'s two setters so that every handler set from now on lets the
 * Agents page have the microphone and answers everything else as the handler
 * it wraps would. Clearing a handler (`null`) leaves only the microphone
 * allowed: every other permission is refused, never opened up.
 */
export function letAgentsPageDictate(session: PermissionSetters): void {
	const setRequest = session.setPermissionRequestHandler.bind(session);
	const setCheck = session.setPermissionCheckHandler.bind(session);

	const wrapRequest = (handler: RequestHandler): RequestHandler => {
		return (contents, permission, callback, details) => {
			if (allowsAgentsMicrophoneRequest(permission, details)) {
				callback(true);
				return;
			}
			if (handler === null) {
				callback(false);
				return;
			}
			handler(contents, permission, callback, details);
		};
	};
	const wrapCheck = (handler: CheckHandler): CheckHandler => {
		return (contents, permission, requestingOrigin, details) => {
			if (
				allowsAgentsMicrophoneCheck(
					permission,
					pageUrlOf(contents),
					requestingOrigin,
					details,
				)
			)
				return true;
			if (handler === null) return false;
			return handler(contents, permission, requestingOrigin, details);
		};
	};

	session.setPermissionRequestHandler = (handler) => {
		setRequest(wrapRequest(handler));
	};
	session.setPermissionCheckHandler = (handler) => {
		setCheck(wrapCheck(handler));
	};
}

function pageUrlOf(contents: WebContents | null): string | undefined {
	try {
		return contents?.getURL();
	} catch {
		return undefined;
	}
}
