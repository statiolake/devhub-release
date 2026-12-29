/**
 * URLs written as plain text: where one starts and where it ends. The one
 * rule every place DevHub finds a URL by its spelling follows — the
 * conversation's Markdown (and so the Orchestrator's threads, the document
 * pane and the editor's markdown), a group chat's and an extension page's
 * (`remarkUrls.ts`), the terminal's links
 * (`terminal/control/links.ts`), the MCP sign-in's output — so a URL ends in
 * the same place wherever it is drawn.
 *
 * GitHub's extended autolinks, made to read Japanese prose:
 *
 * - **Start.** `http://`, `https://`, `ftp://`, `mailto:`, `devhub:`
 *   (`devhubLink.ts`) or `www.` (opened as `http://www.…`), not run on from
 *   a letter, digit or `+ - . _ / @` before it. Anything else may stand
 *   before it, Japanese included: `詳細はhttps://…`.
 * - **What a URL holds.** Printable ASCII but `<`, `>`, `"` and a backtick;
 *   and the letters, marks and digits of other scripts (an IRI:
 *   `…/wiki/Zürich`, `…/wiki/Москва`). Whitespace ends it, and so does every
 *   other character: CJK punctuation and full-width forms (`、。「」（）・：`
 *   and the rest of U+3000–U+303F, U+FF00–U+FFEF), any ideograph, kana or
 *   hangul, and non-ASCII punctuation and symbols (`“”…—→│`, emoji). So
 *   `https://example.com/fooを参照` is `https://example.com/foo`. A raw
 *   `…/wiki/東京` is cut at `東`: a browser copies such a path
 *   percent-encoded (`…/wiki/%E6%9D%B1%E4%BA%AC`, whole), and Japanese
 *   right after a URL is far more often the sentence's. Written
 *   `<https://…/東京>` or `[東京](https://…/東京)` in Markdown it is whole:
 *   Markdown's own link syntax is not this rule's to cut.
 * - **Brackets.** A closing `)`, `]` or `}` at the end is kept only while it
 *   closes one the URL opened: `…/wiki/Foo_(bar)` keeps its `)`, and
 *   `(https://x.com/a)` loses the last one.
 * - **Trailing punctuation.** `. , : ; ! ? ' " * _ ~` at the end are the
 *   sentence's, trimmed again and again with the brackets; an entity
 *   reference at the end (`&amp;`) goes whole, as GitHub trims one.
 *   Inside a URL they are its own: `?b=c&d=e#f`, `user:pw@host:8080`.
 * - A URL that is only its start (`https://`, `www.`) is none.
 *
 * Pure.
 */
import { hasLetter } from "./letters.js";

/** A URL, or a link's target, without its query and fragment. */
export function withoutQuery(url: string): string {
  return url.replace(/[?#].*$/su, "");
}

/** A URL in a text: its characters `[start, end)`, as written and as opened. */
export interface UrlSpan {
  readonly start: number;
  readonly end: number;
  /** As written. */
  readonly text: string;
  /** What it opens: `text`, or `http://` and it for a `www.` one. */
  readonly href: string;
}

const START =
  /(?<![A-Za-z0-9+\-._/@])(?:https?:\/\/|ftp:\/\/|mailto:|devhub:|www\.)/giu;

/** Characters of CJK script, CJK punctuation and full-width forms. */
const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u2e80-\u2fff\u3000-\u303f\u3040-\u30ff\u3190-\u31ff\u3200-\u33ff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/u;

const OTHER_SCRIPT = /^[\p{L}\p{M}\p{N}]$/u;

/** Whether `ch` (one code point) may be part of a URL. */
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

/** `url` without the sentence's punctuation and brackets at its end. */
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

/** Every URL in `text`, in order, none overlapping. */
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
