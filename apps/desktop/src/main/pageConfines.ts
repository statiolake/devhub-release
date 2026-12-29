/**
 * What confines every page DevHub makes, its own and another's: Chromium's
 * sandbox, its preload's world apart from the page's, no Node anywhere in
 * it, and the web's own rules between origins. Each maker of a page spreads
 * this and adds what is its own (a preload, a session).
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
