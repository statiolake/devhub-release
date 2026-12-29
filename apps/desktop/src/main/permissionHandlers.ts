/** A session's permission handlers, which Electron keeps one of each kind of, with no way to read the one in place. */

export type RequestHandler = Parameters<
	Electron.Session["setPermissionRequestHandler"]
>[0];
export type CheckHandler = Parameters<
	Electron.Session["setPermissionCheckHandler"]
>[0];

/** Every handler set on `session` from now on goes through these. */
export function wrapPermissions(
	session: Pick<
		Electron.Session,
		"setPermissionRequestHandler" | "setPermissionCheckHandler"
	>,
	wrapRequest: (handler: RequestHandler) => RequestHandler,
	wrapCheck: (handler: CheckHandler) => CheckHandler,
): void {
	const setRequest = session.setPermissionRequestHandler.bind(session);
	const setCheck = session.setPermissionCheckHandler.bind(session);
	session.setPermissionRequestHandler = (handler) => {
		setRequest(wrapRequest(handler));
	};
	session.setPermissionCheckHandler = (handler) => {
		setCheck(wrapCheck(handler));
	};
}
