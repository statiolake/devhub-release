/**
 * What confines every page DevHub makes, its own and another's. Each maker of a
 * page adds what is its own (a preload, a session).
 */
export const PAGE_CONFINES = {
	sandbox: true,
	contextIsolation: true,
	nodeIntegration: false,
	nodeIntegrationInWorker: false,
	nodeIntegrationInSubFrames: false,
	webSecurity: true,
	allowRunningInsecureContent: false,
	webviewTag: false,
} as const satisfies Electron.WebPreferences;
