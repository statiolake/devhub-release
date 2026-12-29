/**
 * What a Workspace's browser tab's page may be, and how what it opens
 * opens (`docs/browser.md`, "A tab is a view"), in one place. A tab's page
 * is a view of main's (`tabViews.ts`); a popup with features is a window.
 *
 * - Its preferences are DevHub's (`guestPreferences`): sandboxed,
 *   isolated, no Node, never focused by its own navigation, and one
 *   preload of DevHub's, which gives the page back Chromium's own `prompt`
 *   and nothing else (`preload/tabPage.ts`).
 * - A popup with features — `window.open(url, name, "width=…")`, the shape
 *   an OAuth sign-in takes — opens in a small window of its own over
 *   DevHub's, which keeps `window.opener`; every other open is a new tab
 *   (`popupDisposition`).
 */
import { clamp } from "../../model/clamp.js";

/**
 * The preferences a tab's page is given (`tabViews.ts`), with `preload`
 * the path of DevHub's tab preload (`preload/tabPage.ts`, built into
 * `out/preload/tabPage.js`). Throttled in the background as the platform does it, but not
 * while an Agent works on it (`agentHold.ts`): that page is a page in front,
 * whatever the window and the tab. A popup's
 * window is given the same, and is focused as a window is when it opens,
 * unless an Agent's act opened it (`popupWindowOptions`).
 */
export function guestPreferences(preload: string): Electron.WebPreferences {
	return {
		preload,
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
 * Where a new tab goes: in front of the strip (the person sees it at once)
 * or behind the tab in front. Every road that opens a tab says its own:
 * a page's open says it through Chromium's disposition (`popupDisposition`),
 * DevHub's own roads in their call (`WorkspaceBrowserImpl.openTab`).
 */
export type TabDisposition = "foreground" | "background";

/** How a page's `window.open` or link with a target opens. */
export type PopupDisposition = "window" | TabDisposition;

/**
 * Chrome's rule, as Chromium says it: a popup with features (`new-window`)
 * is a window of its own that keeps its opener; a link the person asked to
 * open behind (`background-tab`: middle click, `Ctrl`/`Cmd`+click) a tab
 * behind; everything else — a `target=_blank` link, `window.open` with no
 * features, `Ctrl`/`Cmd`+`Shift`+click (`foreground-tab`) — a tab in front,
 * without its opener.
 */
export function popupDisposition(
	details: Pick<Electron.HandlerDetails, "disposition">,
): PopupDisposition {
	if (details.disposition === "new-window") return "window";
	if (details.disposition === "background-tab") return "background";
	return "foreground";
}

/**
 * The window a popup with features opens in: small, over DevHub's, in the
 * opener's session (Electron keeps it for a popup), with a tab's preferences
 * (`preferences`, `guestPreferences`).
 * One an Agent's act opened is not shown here: a window shown is a window
 * focused, which ends whatever the person was typing in DevHub's window.
 * Its opener shows it without the focus (`showInactive`) once made.
 */
export function popupWindowOptions(
	parent: Electron.BaseWindow | undefined,
	features: string,
	byAgent: boolean,
	preferences: Electron.WebPreferences,
): Electron.BrowserWindowConstructorOptions {
	const size = (name: string, fallback: number): number => {
		const match = new RegExp(`(?:^|,)\\s*${name}\\s*=\\s*(\\d+)`, "u").exec(
			features,
		);
		const value = match === null ? fallback : Number(match[1]);
		return clamp(value, 200, 1600);
	};
	return {
		width: size("width", 600),
		height: size("height", 700),
		...(parent === undefined ? {} : { parent }),
		show: !byAgent,
		autoHideMenuBar: true,
		webPreferences: preferences,
	};
}
