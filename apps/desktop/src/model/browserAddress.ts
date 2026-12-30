/**
 * What the person types in a browser's address: the URL it is, and what is said
 * of what is none.
 */

import { isWebUrl } from "./outsideLinks.js";
import { isLocalName, isLoopbackHost } from "./webHost.js";

/** DevHub's browser has no search engine of its own to send words to. */
export function personUrl(typed: string): string | undefined {
  const text = typed.trim();
  if (text.length === 0) return undefined;
  if (isWebUrl(text) || /^about:/iu.test(text)) return text;
  // A server of this machine's own rarely has a certificate.
  const host = /^(\[[^\]]*\]|[^\s/:]+)(?::\d+)?(?:\/|$)/u.exec(text)?.[1];
  const name = host?.toLowerCase();
  if (name !== undefined && (isLocalName(name) || isLoopbackHost(name)))
    return `http://${text}`;
  if (!/\s/u.test(text) && /^[^/]+\.[^/]+/u.test(text))
    return `https://${text}`;
  return undefined;
}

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
