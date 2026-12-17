/**
 * What a `<webview>` in the window's document may be: the rules for a
 * Workspace's browser tab, each a guest of the document
 * (`docs/browser.md`, "A tab is a webview"), in one place.
 *
 * The document is the only renderer with `webviewTag` on, and it is DevHub's
 * own page — but a webview's attributes are the page's to write, and the
 * guest is somebody else's site. So what the page asked for is not what the
 * guest gets: it gets the preferences below, whatever the attributes said,
 * and a webview that asks to be anything else is not attached at all.
 *
 * (a) A webview is never moved in the document: Chromium destroys the guest
 *     when its element leaves the document, and a reparented webview is a
 *     page loaded again from nothing (measured: the guest id changes, the
 *     page's state is gone). The document keeps them in one layer of their
 *     own and places them by CSS (`shell/pageHost/webviewLayer.ts`).
 * (b) A webview is never `display: none`: a guest not laid out stops
 *     painting, and a screenshot of it never comes back (measured:
 *     `capturePage` and CDP's both time out). Nor is it transparent: a
 *     page not drawn stops its frames (measured: `requestAnimationFrame`
 *     fell to a few a second). One not on screen is laid out at its size
 *     under the shell's ground, taking no input, and drawn there only while
 *     an Agent works on it (`held`, `agentHold.ts`); otherwise it is
 *     `visibility: hidden`, its frame hidden to Chromium, and costs nothing.
 * (c) Its preferences are DevHub's (`guestPreferences`): sandboxed, isolated,
 *     no Node, no preload, in a partition one of
 *     the Workspaces' browsers made (`partitionAllowed`). Anything else is
 *     refused (`willAttach`).
 * (d) Its keys reach the chord router as every web contents' do
 *     (`main/shell/keyboard.ts`, `web-contents-created`), and the pane's own
 *     keys through `before-input-event` on the guest (`workspaceBrowser.ts`).
 * (e) Everything DevHub does to a tab it does to the guest's web contents:
 *     its session, its debugger (`DebuggerMux`), `capturePage`, downloads,
 *     permissions, find, zoom, its context menu, audio, and a crashed page's
 *     reload.
 * (f) A popup with features — `window.open(url, name, "width=…")`, the
 *     shape an OAuth sign-in takes — opens in a small window of its own over
 *     DevHub's, which keeps `window.opener`; every other open is a new tab
 *     (`popupDisposition`).
 */

/**
 * The preferences a tab's guest is given, whatever its element asked for
 * (rule c). Throttled in the background as the platform does it, but not
 * while an Agent works on it (`agentHold.ts`): that page is a page in front,
 * whatever the window and the tab. A popup's
 * window is given the same, and is focused as a window is when it opens,
 * unless an Agent's act opened it (`popupWindowOptions`).
 */
export function guestPreferences(): Electron.WebPreferences {
	return {
		sandbox: true,
		contextIsolation: true,
		nodeIntegration: false,
		nodeIntegrationInSubFrames: false,
		nodeIntegrationInWorker: false,
		webSecurity: true,
		allowRunningInsecureContent: false,
		spellcheck: false,
		webviewTag: false,
		// A page that navigates never takes the keyboard: an Agent drives a
		// tab while the person types in a terminal, and Electron focuses a
		// web contents on every navigation unless told not to.
		focusOnNavigation: false,
	};
}

/**
 * Whether a guest may attach: what its element asked for, against what a
 * tab may be (rule c). The page writes `partition` and nothing else; a
 * `src` of its own, Node, a preload or a partition no browser made are
 * each a refusal.
 */
export function attachRefusal(
	asked: Electron.WebPreferences,
	params: Record<string, string>,
	partitionAllowed: (partition: string) => boolean,
): string | undefined {
	const partition = params["partition"] ?? "";
	if (!partitionAllowed(partition))
		return `the partition ${JSON.stringify(partition)} is not a browser's`;
	const src = params["src"] ?? "";
	if (src !== "" && src !== "about:blank")
		return "a tab's page is loaded by DevHub, never by its element";
	if (
		asked.nodeIntegration === true ||
		asked.nodeIntegrationInSubFrames === true
	)
		return "a tab never has Node";
	const preload =
		(asked as { preloadURL?: string }).preloadURL ?? asked.preload;
	if (preload !== undefined && preload !== "")
		return "a tab has no preload: it is somebody else's document";
	return undefined;
}

/**
 * Hold every webview the document attaches to the rules: refuse what
 * `attachRefusal` refuses, said in the log, and give the rest DevHub's
 * preferences.
 */
export function guardWebviews(
	host: Electron.WebContents,
	partitionAllowed: (partition: string) => boolean,
): void {
	host.on("will-attach-webview", (event, preferences, params) => {
		const refusal = attachRefusal(
			preferences,
			params as unknown as Record<string, string>,
			partitionAllowed,
		);
		if (refusal !== undefined) {
			console.error(`[devhub] a webview was refused: ${refusal}`);
			event.preventDefault();
			return;
		}
		// Everything the element asked for goes but its partition, which is
		// one a browser made (`attachRefusal`): without it the guest is in
		// the default session, not its tab's profile (measured).
		for (const key of Object.keys(preferences))
			delete (preferences as Record<string, unknown>)[key];
		Object.assign(preferences, guestPreferences(), {
			partition: params.partition,
		});
	});
}

/** How a page's `window.open` or link with a target opens (rule f). */
export type PopupDisposition = "window" | "tab" | "background-tab";

/**
 * A popup with features (Chromium's `new-window`) is a window of its own
 * that keeps its opener; a link opened in the background is a tab behind;
 * everything else a tab in front, without its opener.
 */
export function popupDisposition(
	details: Pick<Electron.HandlerDetails, "disposition">,
): PopupDisposition {
	if (details.disposition === "new-window") return "window";
	if (details.disposition === "background-tab") return "background-tab";
	return "tab";
}

/**
 * The window a popup with features opens in: small, over DevHub's, in the
 * opener's session (Electron keeps it for a popup), with a tab's preferences.
 * One an Agent's act opened is not shown here: a window shown is a window
 * focused, which ends whatever the person was typing in DevHub's window
 * (#335). Its opener shows it without the focus (`showInactive`) once made.
 */
export function popupWindowOptions(
	parent: Electron.BaseWindow | undefined,
	features: string,
	byAgent: boolean,
): Electron.BrowserWindowConstructorOptions {
	const size = (name: string, fallback: number): number => {
		const match = new RegExp(`(?:^|,)\\s*${name}\\s*=\\s*(\\d+)`, "u").exec(
			features,
		);
		const value = match === null ? fallback : Number(match[1]);
		return Math.max(200, Math.min(1600, value));
	};
	return {
		width: size("width", 600),
		height: size("height", 700),
		...(parent === undefined ? {} : { parent }),
		show: !byAgent,
		autoHideMenuBar: true,
		webPreferences: guestPreferences(),
	};
}
