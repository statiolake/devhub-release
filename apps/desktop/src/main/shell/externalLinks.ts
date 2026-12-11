/**
 * Where a URL that is not DevHub's own page goes: the link opener — a
 * Workspace's browser, or the system's (`AppController.openLink`).
 *
 * DevHub draws exactly one kind of page — its own bundle, served from
 * `devhub-app:`. Everything else a page can reach is somebody else's document,
 * and the app has no chrome for one: no address bar, no back button, no
 * reload. Electron's defaults do not know that. A bare `window.open` from a
 * renderer makes a `BrowserWindow` out of nothing, with DevHub's preload and
 * DevHub's title, and drops a stranger's page into it — which is exactly the
 * small broken DevHub window a terminal hyperlink used to produce.
 *
 * So the rule is stated once, for every contents DevHub itself owns: it
 * never navigates and no window is ever minted; a navigation or a window
 * request whose URL is not the shell's own scheme goes to the one link
 * opener (`setLinkOpener`).
 * It is deliberately not per-caller — a page choosing its own policy is how
 * one path ends up opening links correctly and another one silently does not.
 *
 * This is the backstop. The surfaces that *know* they are showing someone
 * else's link — a terminal's OSC 8 hyperlink — send it out over the
 * `openLink` channel themselves, so that a refusal is reported to the
 * person instead of disappearing into a handler nobody is awaiting.
 */

import { isFrameOf } from "./framesProtocol.js";
import { electron } from "../electron.js";
import { SHELL_SCHEME } from "./shellPageProtocol.js";
import { DIAGRAMS_PAGE } from "../../ipc/origins.js";

/**
 * Whether this URL is something to hand to the browser.
 *
 * Two things are not. DevHub's own page, on the scheme it owns, is the one
 * document these contents are allowed to be showing. And `about:blank` is not a
 * link at all — it is what a bare `window.open()` asks for, a blank window to
 * write into later, which is a request DevHub has no answer to; asking the
 * operating system to open it would be nonsense reaching the person as a
 * flickering browser tab.
 */
/** Where a link a page let go of opens; set once the app runs. */
let opener:
	| ((url: string, from: Electron.WebContents) => Promise<void>)
	| undefined;

/**
 * The app's one way to open a link (`AppController.openLink`). Until it is
 * set no Workspace exists, so there is no browser of DevHub's to open one in:
 * the system's handler takes it.
 */
export function setLinkOpener(
	open: (url: string, from: Electron.WebContents) => Promise<void>,
): void {
	opener = open;
}

function leave(url: string, from: Electron.WebContents): void {
	const open =
		opener ??
		((link: string) => electron.shell.openExternal(link) as Promise<void>);
	void open(url, from).catch((error: unknown) => {
		console.error(`[devhub] ${url} could not be opened`, error);
	});
}

function leavesTheApp(url: string): boolean {
	// A local file is opened only from 内蔵ブラウザで開く / システムブラウザで開く,
	// in a trusted folder (`fileInBrowser.ts`): never handed on from here.
	return (
		!url.startsWith(`${SHELL_SCHEME}:`) &&
		!url.startsWith("about:") &&
		!/^file:/iu.test(url)
	);
}

/**
 * Whether a frame inside a page may load this: only its own document, or
 * the diagrams frame's page (`ipc/origins.ts`), DevHub's own. The address
 * as given, with no query or fragment: nothing else at that origin is
 * framed.
 */
export function staysInItsFrame(url: string): boolean {
	return (
		url === "about:srcdoc" || url === "about:blank" || url === DIAGRAMS_PAGE
	);
}

/**
 * Make one of DevHub's own web contents send links to the browser.
 *
 * Called for the window's one document (`shellWindow.ts`): it never
 * navigates and opens no window; a link out goes to the link opener. A
 * browser tab is a guest with rules of its own (`browser/webviews.ts`).
 */
export function sendLinksToTheBrowser(contents: Electron.WebContents): void {
	contents.setWindowOpenHandler(({ url }) => {
		if (leavesTheApp(url)) leave(url, contents);
		// Never `allow`. There is no second DevHub window, and a window with
		// somebody else's page in it wearing DevHub's preload is worse than no
		// window at all.
		return { action: "deny" };
	});
	// A frame inside the page — a GUI Agent's ```html preview, a sandboxed
	// `srcdoc` — stays on the document it was given. Anything else would be a
	// stranger's page fetched into DevHub's, by a link or a `<meta refresh>`
	// nobody clicked; it is refused, not sent to the browser.
	// An extension page's web frame loads its own registered
	// `devhub-frame://` token and nothing else.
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
		// The page replacing itself with any other document — a stranger's,
		// a blank one, another of DevHub's own pages — would take the
		// sidebar, the surfaces and every live attachment with it. It never
		// navigates: a reload is not a navigation it hears.
		event.preventDefault();
		if (leavesTheApp(url)) leave(url, contents);
	});
}
