/**
 * URLs written as plain text: where one starts and where it ends
 * (`docs/agent-gui.md`, "URLs in the text"): the one rule every place DevHub
 * finds a URL by its spelling follows.
 */
import type { TextSpan } from "./textParts.js";
import { hasLetter } from "./letters.js";

export function withoutQuery(url: string): string {
  return url.replace(/[?#].*$/su, "");
}

export interface UrlSpan extends TextSpan {
  readonly text: string;
  /** What it opens: `text`, or `http://` and it for a `www.` one. */
  readonly href: string;
}

const START =
  /(?<![A-Za-z0-9+\-._/@])(?:https?:\/\/|ftp:\/\/|mailto:|devhub:|www\.)/giu;

const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u2e80-\u2fff\u3000-\u303f\u3040-\u30ff\u3190-\u31ff\u3200-\u33ff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/u;

const OTHER_SCRIPT = /^[\p{L}\p{M}\p{N}]$/u;

/** `ch` is one code point. */
export function isUrlChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  if (code < 0x80) return code > 0x20 && code !== 0x7f && !'<>"`'.includes(ch);
  return OTHER_SCRIPT.test(ch) && !CJK.test(ch);
}

const TRAILING = /[.,:;!?'"*_~]$/u;
const ENTITY = /&[A-Za-z0-9]+;$/u;
const OPENING: Readonly<Record<string, string>> = {
  ")": "(",
  "]": "[",
  "}": "{",
};

function count(text: string, char: string): number {
  let n = 0;
  for (const c of text) if (c === char) n++;
  return n;
}

function trimmed(url: string, least: number): string {
  for (;;) {
    if (url.length <= least) return url;
    const entity = ENTITY.exec(url);
    if (entity !== null) {
      url = url.slice(0, entity.index);
      continue;
    }
    if (TRAILING.test(url)) {
      url = url.slice(0, -1);
      continue;
    }
    const last = url[url.length - 1]!;
    const open = OPENING[last];
    if (open !== undefined && count(url, open) < count(url, last)) {
      url = url.slice(0, -1);
      continue;
    }
    return url;
  }
}

export function findUrls(text: string): readonly UrlSpan[] {
  const out: UrlSpan[] = [];
  START.lastIndex = 0;
  for (let match = START.exec(text); match !== null; match = START.exec(text)) {
    const start = match.index;
    const prefix = match[0].length;
    let end = start + prefix;
    while (end < text.length) {
      const ch = String.fromCodePoint(text.codePointAt(end)!);
      if (!isUrlChar(ch)) break;
      end += ch.length;
    }
    const url = trimmed(text.slice(start, end), prefix);
    START.lastIndex = Math.max(start + url.length, start + 1);
    if (!hasLetter(url.slice(prefix))) continue;
    const www = match[0].toLowerCase() === "www.";
    out.push({
      start,
      end: start + url.length,
      text: url,
      href: www ? `http://${url}` : url,
    });
  }
  return out;
}
