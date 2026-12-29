/**
 * What the default session grants: the session of DevHub's own pages (the
 * window's document, the Settings, Task Manager and Token Manager windows)
 * and of the frames in them (the diagrams frame, extension frames).
 *
 * Electron grants every permission a page asks for when a session has no
 * handler. Here nothing is granted but writing plain text to the clipboard
 * (a terminal's copy, `SurfaceState.tsx`), which gives a page nothing of
 * the person's; and the window's document's microphone for dictation, which
 * `voice/microphonePermission.ts` lets through ahead of these handlers. A
 * browser's pages are in profiles of their own with handlers of their own
 * (`browser/session.ts`).
 */

import type { Session } from "electron";

/** A page's `navigator.clipboard.write`: granted, but on a page a secret was filled into (`BrowserHost`). */
export const COPY_PERMISSION = "clipboard-sanitized-write";

const GRANTED = new Set([COPY_PERMISSION]);

/** Whether the default session grants `permission` by itself. */
export function grantedToDevhubPages(permission: string): boolean {
	return GRANTED.has(permission);
}

/** Hold the default session to `grantedToDevhubPages`. */
export function holdDefaultPermissions(
	session: Pick<
		Session,
		"setPermissionRequestHandler" | "setPermissionCheckHandler"
	>,
): void {
	session.setPermissionRequestHandler((_contents, permission, callback) => {
		callback(grantedToDevhubPages(permission));
	});
	session.setPermissionCheckHandler((_contents, permission) =>
		grantedToDevhubPages(permission),
	);
}
