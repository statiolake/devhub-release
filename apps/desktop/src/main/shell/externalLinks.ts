/**
 * Where a URL that is not DevHub's own page goes.
 *
 * Everything but DevHub's own bundle, served from `devhub-app:`, is somebody
 * else's document, and the app has no chrome for one: no address bar, no back
 * button, no reload. Electron's defaults do not know that: a bare `window.open`
 * from a renderer makes a `BrowserWindow` with DevHub's preload and DevHub's
 * title, and drops a stranger's page into it.
 *
 * So one rule holds for every contents DevHub itself owns, and no page chooses
 * its own: it never navigates and no window is made, and a URL that leaves the
 * app goes to the one link opener (`setLinkOpener`).
 *
 * This is the backstop. A surface that knows it is showing someone else's link
 * (a terminal's OSC 8 hyperlink) sends it over the `openLink` channel itself,
 * so that a refusal is said to the person.
 */

import { isFileUrl } from "../../model/outsideLinks.js";
import { failureStack } from "../../model/failure.js";
import { DIAGRAMS_PAGE, PAGE_SCHEME } from "../../model/origins.js";
import { isFrameOf } from "./framesProtocol.js";

let opener:
	| ((url: string, from: Electron.WebContents) => Promise<void>)
	| undefined;

/** Let go of before the link opener was set, in order. */
const waiting: { readonly url: string; readonly from: Electron.WebContents }[] =
	[];

/**
 * A link let go of before then waits for it: no URL is ever handed to the
 * system's handler from here, whatever the timing.
 */
export function setLinkOpener(
	open: (url: string, from: Electron.WebContents) => Promise<void>,
): void {
	opener = open;
	for (const one of waiting.splice(0)) leave(one.url, one.from);
}

function leave(url: string, from: Electron.WebContents): void {
	if (opener === undefined) {
		waiting.push({ url, from });
		console.warn(
			`[devhub] ${url} waits for DevHub to finish starting before it is opened`,
		);
		return;
	}
	void opener(url, from).catch((error: unknown) => {
		console.error(`[devhub] ${url} could not be opened`, failureStack(error));
	});
}

/**
 * `about:blank` is not a link: it is what a bare `window.open()` asks for, a
 * blank window to write into later, and the system asked to open it would
 * flicker a browser tab.
 */
function leavesTheApp(url: string): boolean {
	// A local file is opened only from 内蔵ブラウザで開く / システムブラウザで開く,
	// in a trusted folder (`fileInBrowser.ts`).
	return (
		!url.startsWith(`${PAGE_SCHEME}:`) &&
		!url.startsWith("about:") &&
		!isFileUrl(url)
	);
}

/**
 * Its own document, or the diagrams frame's page (`model/origins.ts`), DevHub's
 * own. The address as given, with no query or fragment: nothing else at that
 * origin is framed.
 */
export function staysInItsFrame(url: string): boolean {
	return (
		url === "about:srcdoc" || url === "about:blank" || url === DIAGRAMS_PAGE
	);
}

/**
 * Called for the window's one document (`shellWindow.ts`). A browser tab is a
 * guest with rules of its own (`browser/pagePolicy.ts`).
 */
export function sendLinksToTheBrowser(contents: Electron.WebContents): void {
	contents.setWindowOpenHandler(({ url }) => {
		if (leavesTheApp(url)) leave(url, contents);
		return { action: "deny" };
	});
	// A frame inside the page (a GUI Agent's ```html preview, a sandboxed
	// `srcdoc`) stays on the document it was given: anything else would be a
	// stranger's page fetched into DevHub's, by a link or a `<meta refresh>`
	// nobody clicked, so it is not sent to the browser either. An extension page's
	// web frame loads its own registered `devhub-frame://` token and nothing else.
	contents.on("will-frame-navigate", (event) => {
		if (
			!event.isMainFrame &&
			!staysInItsFrame(event.url) &&
			!isFrameOf(event.url, contents)
		) {
			event.preventDefault();
		}
	});
	contents.on("will-navigate", (event, url) => {
		// The page replacing itself with any other document, another of DevHub's own
		// pages included, would take the sidebar, the surfaces and every live
		// attachment with it. A reload is not a navigation it hears.
		event.preventDefault();
		if (leavesTheApp(url)) leave(url, contents);
	});
}
