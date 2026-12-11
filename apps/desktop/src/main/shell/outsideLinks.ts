/**
 * What a URL DevHub is asked to open outside a page is, in one place: every
 * road that opens one (a link in a conversation or a request card, a
 * terminal's link, a page's link to another app, a tab handed to the system
 * browser) asks this first.
 *
 * - **The web** (`http`, `https`): DevHub's own browser, or the system's.
 * - **Mail** (`mailto`): the system's mail app, as a person's click on it
 *   anywhere opens it.
 * - **Refused**: what reaches the person's machine itself or DevHub's own
 *   pages — a local file (`file:`; opened only by 内蔵ブラウザで開く /
 *   システムブラウザで開く on an HTML file in a trusted folder,
 *   `fileInBrowser.ts`), a document made from text (`data:`, `blob:`),
 *   script (`javascript:`), DevHub's own places (`devhub:`, `devhub-app:`)
 *   and the browser's (`about:`, `chrome:`, `view-source:`, `devtools:`), and
 *   what is not a URL at all.
 * - **Asked**: any other scheme is another app's (`zoommtg:`, `smb:`,
 *   `vscode:`), which can do anything that app does: the person is asked
 *   first, in the browser's pane, as a page's link to one is
 *   (`BrowserHost.askExternal`).
 */

export type OutsideLink =
	| { readonly kind: "web" }
	| { readonly kind: "mail" }
	| { readonly kind: "ask"; readonly scheme: string }
	| { readonly kind: "refused"; readonly why: string };

const REFUSED: Record<string, string> = {
	"file:":
		"ローカルファイルはこの経路では開きません。信頼したフォルダの HTML ファイルを「内蔵ブラウザで開く」「システムブラウザで開く」で開いてください。",
	"data:": "data: の URL は開きません。",
	"blob:": "blob: の URL は開きません。",
	"javascript:": "javascript: の URL は開きません。",
	"devhub:": "devhub: のリンクは DevHub の中の場所で、外では開きません。",
	"devhub-app:": "DevHub 自身のページは外では開きません。",
	"about:": "about: の URL は開きません。",
	"chrome:": "chrome: の URL は開きません。",
	"view-source:": "view-source: の URL は開きません。",
	"devtools:": "devtools: の URL は開きません。",
	"filesystem:": "filesystem: の URL は開きません。",
};

/** What opening `url` outside a page is: the one rule. */
export function outsideLink(url: string): OutsideLink {
	let scheme: string;
	try {
		scheme = new URL(url).protocol.toLowerCase();
	} catch {
		return { kind: "refused", why: `${url} は URL ではありません。` };
	}
	if (scheme === "http:" || scheme === "https:") return { kind: "web" };
	if (scheme === "mailto:") return { kind: "mail" };
	const why = REFUSED[scheme];
	if (why !== undefined) return { kind: "refused", why };
	return { kind: "ask", scheme };
}
