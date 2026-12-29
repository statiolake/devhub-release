/**
 * What the person types in a browser's address: the URL it is, and what is
 * said of what is none. The address asks before it lets go of what was typed
 * (`shell/pageHost/BrowserAddress.tsx`), and main before it opens anything.
 */

import { isWebUrl } from "./outsideLinks.js";
import { isLoopbackHost } from "./webHost.js";

/**
 * What was typed, as a URL: one with a scheme as it
 * is, a host (a dot, no spaces) as https. Nothing else: DevHub's browser has
 * no search engine of its own to send words to.
 */
export function personUrl(typed: string): string | undefined {
  const text = typed.trim();
  if (text.length === 0) return undefined;
  if (isWebUrl(text) || /^about:/iu.test(text)) return text;
  // A server of this machine's own rarely has a certificate.
  const host = /^(\[[^\]]*\]|[^\s/:]+)(?::\d+)?(?:\/|$)/u.exec(text)?.[1];
  if (host !== undefined && isLoopbackHost(host.toLowerCase()))
    return `http://${text}`;
  if (!/\s/u.test(text) && /^[^/]+\.[^/]+/u.test(text))
    return `https://${text}`;
  return undefined;
}

/** What is said of an address that is none: what opens instead. */
export function notAnAddress(typed: string): string {
  return `「${typed.trim()}」は DevHub のブラウザで開けるアドレスではありません。https:// で始まる URL か、example.com や localhost:3000 のような名前を入力してください。言葉での検索はできません。`;
}

/** An address's site as the person reads it: its host, else the address as it is. */
export function siteHost(address: string): string {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
}

/** Whether a tab at `url` shows no page yet: a new tab, or one whose first load has not begun. */
export function isBlankTab(url: string): boolean {
  return url === "" || url === "about:blank";
}
