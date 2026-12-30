/**
 * Chromium's half of the microphone; macOS's is `voiceIpc.ts`'s.
 *
 * Without a permission handler that says yes, `getUserMedia` fails with
 * Chromium's bare "Permission denied" even after the system prompt was answered
 * with Allow. Electron keeps one handler of each kind per session, with no way
 * to read the one in place, so the two setters on the default session are
 * wrapped the moment the app is ready. A browser's pages are in partitions of
 * their own (`main/browser/pagePolicy.ts`), whose handlers are not these.
 */

import { withoutQuery } from "../../model/urlText.js";
import type { Session, WebContents } from "electron";
import { SHELL_DOCUMENT, SHELL_ORIGIN } from "../../model/origins.js";
import {
	wrapPermissions,
	type CheckHandler,
	type RequestHandler,
} from "../permissionHandlers.js";

function isAgentsPage(url: string | undefined): boolean {
	if (url === undefined) return false;
	return withoutQuery(url) === SHELL_DOCUMENT;
}

/**
 * Only audio: a request that also wants the camera, or names no media type at
 * all, goes to whatever handler would have answered it anyway.
 */
export function allowsAgentsMicrophoneRequest(
	permission: string,
	details: Partial<
		Pick<Electron.MediaAccessPermissionRequest, "requestingUrl" | "mediaTypes">
	>,
): boolean {
	if (permission !== "media") return false;
	if (!isAgentsPage(details.requestingUrl)) return false;
	const types = details.mediaTypes ?? [];
	return types.length > 0 && types.every((type) => type === "audio");
}

/** A check names one media type, and an origin. */
export function allowsAgentsMicrophoneCheck(
	permission: string,
	pageUrl: string | undefined,
	requestingOrigin: string,
	details: Pick<
		Electron.PermissionCheckHandlerHandlerDetails,
		"mediaType" | "requestingUrl"
	>,
): boolean {
	if (permission !== "media") return false;
	if (details.mediaType !== "audio") return false;
	if (requestingOrigin !== SHELL_ORIGIN) return false;
	return isAgentsPage(details.requestingUrl ?? pageUrl);
}

type PermissionSetters = Pick<
	Session,
	"setPermissionRequestHandler" | "setPermissionCheckHandler"
>;

/**
 * Clearing a handler (`null`) leaves only the microphone allowed: every other
 * permission is refused, never opened up.
 */
export function letAgentsPageDictate(session: PermissionSetters): void {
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

	wrapPermissions(session, wrapRequest, wrapCheck);
}

function pageUrlOf(contents: WebContents | null): string | undefined {
	try {
		return contents?.getURL();
	} catch {
		return undefined;
	}
}
