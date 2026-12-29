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
 *   (`PageQuestions.askExternal`). A link in a terminal's output is text a
 *   program printed, so it starts no other app: refused (`printedLink`).
 */

import { cutTo } from "./cutText.js";
import { PAGE_SCHEME } from "./origins.js";
import type { BrowserContainer } from "./browserContainer.js";
import { isHtmlFile, BROWSER_OPENER_LABELS } from "./fileOpeners.js";
import { scrubSecrets } from "./secretShapes.js";
import { DEVHUB_SCHEME } from "./devhubLink.js";

export type OutsideLink =
  | { readonly kind: "web" }
  | { readonly kind: "mail" }
  | { readonly kind: "ask"; readonly scheme: string }
  | { readonly kind: "refused"; readonly reason: string };

/** The schemes whose URLs open nowhere, with nothing else to say of them. */
const NEVER_OPENED = [
  "data:",
  "blob:",
  "javascript:",
  "about:",
  "chrome:",
  "chrome-extension:",
  "view-source:",
  "devtools:",
  "filesystem:",
];

const REFUSED: Record<string, string> = {
  ...Object.fromEntries(
    NEVER_OPENED.map((scheme) => [scheme, `${scheme} の URL は開きません。`]),
  ),
  "file:": `ローカルファイルはこの経路では開きません。信頼したフォルダの HTML ファイルを「${BROWSER_OPENER_LABELS.builtin}」「${BROWSER_OPENER_LABELS.system}」で開いてください。`,
  [DEVHUB_SCHEME]: "devhub: のリンクは DevHub の中の場所で、外では開きません。",
  [`${PAGE_SCHEME}:`]: "DevHub 自身のページは外では開きません。",
};

/**
 * A URL as a notice quotes it, which is kept and may be told by the system:
 * whole unless it is very long (a `data:` one is a document), and without
 * what is shaped as a credential.
 */
export function quotedUrl(url: string): string {
  return cutTo(scrubSecrets(url.trim()), 200);
}

/** Whether a URL is the web's (`http`, `https`). */
export function isWebAddress(url: Pick<URL, "protocol">): boolean {
  return url.protocol === "http:" || url.protocol === "https:";
}

/** `text` read as an address of the web's (`isWebAddress`); undefined: it is none. */
export function webAddress(text: string): URL | undefined {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  return url && isWebAddress(url) ? url : undefined;
}

/**
 * Whether a text is a whole address of the web, its `//` written out: what a
 * browser would mend into one (`https:x`, a space before it) is none.
 */
export function isWebUrl(text: string): boolean {
  return /^https?:\/\//iu.test(text) && URL.canParse(text);
}

/** An address as a page has it (`http://host` is `http://host/`, its host in ASCII), so that one page's two spellings are one; anything else as it is written. */
export function spelledAddress(text: string): string {
  return URL.canParse(text) ? new URL(text).href : text;
}

/** Whether a text is the address of a file on a machine (`file:`). */
export function isFileUrl(text: string): boolean {
  return /^file:/iu.test(text);
}

/** Whether a picture's target, as a text writes it, is a file, not an address (`https:`, `//host`) nor a place in the text (`#a`). */
export function namesFile(target: string): boolean {
  return target !== "" && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu.test(target);
}

/** The system browser is given the web's pages only. */
export function notAWebPage(url: string): string {
  return `${url} は Web ページではないため、システムブラウザでは開きません。`;
}

/** What opening `url` outside a page is: the one rule. */
export function outsideLink(url: string): OutsideLink {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: "refused", reason: `${url} は URL ではありません。` };
  }
  if (isWebAddress(parsed)) return { kind: "web" };
  const scheme = parsed.protocol;
  if (scheme === "mailto:") return { kind: "mail" };
  const why = REFUSED[scheme];
  if (why !== undefined) return { kind: "refused", reason: why };
  return { kind: "ask", scheme };
}

/**
 * What the page a browser tab shows is to the system browser
 * (システムブラウザで開く): the web, or an HTML file of the folder its
 * container serves. The toolbar and the keys offer the act by it, and main
 * hands over by it, a file only once it is really inside the folder
 * (`main/browser/localFiles.ts`).
 */
export function pageOutside(
  url: string,
  container: BrowserContainer,
):
  | Extract<OutsideLink, { readonly kind: "web" | "refused" }>
  | { readonly kind: "file"; readonly folder: string } {
  const link = outsideLink(url);
  if (link.kind === "web") return link;
  if (container.kind === "local" && isFileUrl(url) && isHtmlFile(url))
    return { kind: "file", folder: container.folder };
  return link.kind === "refused"
    ? link
    : { kind: "refused", reason: notAWebPage(url) };
}

/**
 * What a link in a terminal's output is, which any program there may have
 * printed: the web and mail as anywhere, and nothing that starts another app,
 * not even by asking. Main decides by it (`openTerminalLink`); the page
 * underlines by it what would open.
 */
export function printedLink(
  url: string,
): Exclude<OutsideLink, { readonly kind: "ask" }> {
  const link = outsideLink(url);
  return link.kind === "ask"
    ? {
        kind: "refused",
        reason: `ターミナルから開くのは http、https、mailto のリンクだけです。${link.scheme} のリンクは、出力の文字からほかのアプリが起動しないように開きません。`,
      }
    : link;
}
