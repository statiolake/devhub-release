import { describe, expect, it } from "vitest";
import { findUrls, isUrlChar } from "./urlText.js";

/** The text, and the URLs found in it as written (and opened, when not). */
const CORPUS: readonly (readonly [
  string,
  readonly (string | [string, string])[],
])[] = [
  // Japanese right after a URL is the sentence's.
  ["https://example.com/foo を参照", ["https://example.com/foo"]],
  ["https://example.com/fooを参照", ["https://example.com/foo"]],
  ["詳細はhttps://example.com/fooを参照", ["https://example.com/foo"]],
  ["https://example.com/foo。次へ", ["https://example.com/foo"]],
  [
    "https://example.com/foo、https://example.com/bar",
    ["https://example.com/foo", "https://example.com/bar"],
  ],
  ["https://example.com/ａ", ["https://example.com/"]],
  ["https://example.com/한국어", ["https://example.com/"]],
  // Full-width and CJK brackets.
  [
    "（https://github.com/acme/app/pull/12）",
    ["https://github.com/acme/app/pull/12"],
  ],
  [
    "PR（https://github.com/acme/app/pull/12）を見て",
    ["https://github.com/acme/app/pull/12"],
  ],
  ["「https://example.com/a」", ["https://example.com/a"]],
  [
    "『https://example.com/a』【https://example.com/b】",
    ["https://example.com/a", "https://example.com/b"],
  ],
  [
    "https://example.com/a・https://example.com/b",
    ["https://example.com/a", "https://example.com/b"],
  ],
  ["https://example.com/a：説明", ["https://example.com/a"]],
  ["https://example.com/a！？", ["https://example.com/a"]],
  // ASCII brackets: kept only when the URL opened them.
  ["(https://x.com/a)", ["https://x.com/a"]],
  ["[https://x.com/a]", ["https://x.com/a"]],
  ["{https://x.com/a}", ["https://x.com/a"]],
  [
    "https://en.wikipedia.org/wiki/Foo_(bar)",
    ["https://en.wikipedia.org/wiki/Foo_(bar)"],
  ],
  [
    "(https://en.wikipedia.org/wiki/Foo_(bar))",
    ["https://en.wikipedia.org/wiki/Foo_(bar)"],
  ],
  [
    "(see https://en.wikipedia.org/wiki/Foo_(bar)).",
    ["https://en.wikipedia.org/wiki/Foo_(bar)"],
  ],
  ["https://x.com/a[1]", ["https://x.com/a[1]"]],
  // Trailing punctuation, repeatedly, with brackets and quotes.
  ["https://x.com/a.", ["https://x.com/a"]],
  ["https://x.com/a,", ["https://x.com/a"]],
  ["https://x.com/a!", ["https://x.com/a"]],
  ["https://x.com/a?", ["https://x.com/a"]],
  ["https://x.com/a:", ["https://x.com/a"]],
  ["https://x.com/a;", ["https://x.com/a"]],
  ["https://x.com/a**", ["https://x.com/a"]],
  ["https://x.com/a_", ["https://x.com/a"]],
  ["https://x.com/a~~", ["https://x.com/a"]],
  ["'https://x.com/a'", ["https://x.com/a"]],
  ['"https://x.com/a"', ["https://x.com/a"]],
  ["(https://x.com/a).", ["https://x.com/a"]],
  ["https://x.com/a.)", ["https://x.com/a"]],
  ["“https://x.com/a”", ["https://x.com/a"]],
  ["https://x.com/a…", ["https://x.com/a"]],
  ["https://x.com/a.b/c.html.", ["https://x.com/a.b/c.html"]],
  // Entities, as GitHub trims them.
  ["https://x.com/?a=1&amp;", ["https://x.com/?a=1"]],
  ["https://x.com/?a=1&amp;.", ["https://x.com/?a=1"]],
  ["https://x.com/?a=1&b;c", ["https://x.com/?a=1&b;c"]],
  // Query, fragment, port, authentication.
  ["https://x.com/a?b=c&d=e#f", ["https://x.com/a?b=c&d=e#f"]],
  ["http://localhost:8080/path?x=1", ["http://localhost:8080/path?x=1"]],
  [
    "https://user:pass@host.example:8443/p",
    ["https://user:pass@host.example:8443/p"],
  ],
  ["ftp://files.example.com/pub/a.tgz", ["ftp://files.example.com/pub/a.tgz"]],
  ["mailto:someone@example.com.", ["mailto:someone@example.com"]],
  // Angle brackets end it.
  ["<https://x.com/a>", ["https://x.com/a"]],
  ["<https://x.com/a>を見て", ["https://x.com/a"]],
  // In Markdown link syntax read as plain text (the terminal): the `)` is not its.
  ["[t](https://x.com/a)", ["https://x.com/a"]],
  // IRIs: other scripts' letters are the URL's, CJK never.
  [
    "https://de.wikipedia.org/wiki/Zürich",
    ["https://de.wikipedia.org/wiki/Zürich"],
  ],
  [
    "https://ru.wikipedia.org/wiki/Москва",
    ["https://ru.wikipedia.org/wiki/Москва"],
  ],
  ["https://ja.wikipedia.org/wiki/東京", ["https://ja.wikipedia.org/wiki/"]],
  // Percent-encoded paths are whole.
  [
    "https://ja.wikipedia.org/wiki/%E6%9D%B1%E4%BA%AC を見て",
    ["https://ja.wikipedia.org/wiki/%E6%9D%B1%E4%BA%AC"],
  ],
  [
    "https://ja.wikipedia.org/wiki/%E6%9D%B1%E4%BA%AC。",
    ["https://ja.wikipedia.org/wiki/%E6%9D%B1%E4%BA%AC"],
  ],
  // www.
  [
    "www.example.com/aを参照",
    [["www.example.com/a", "http://www.example.com/a"]],
  ],
  ["see www.example.com.", [["www.example.com", "http://www.example.com"]]],
  // devhub: links.
  ["devhub:agent/3f2a9c1eを見て", ["devhub:agent/3f2a9c1e"]],
  ["（devhub:task/12）", ["devhub:task/12"]],
  [
    "devhub:file/Users/me/app/src/a%20b.ts:12:3.",
    ["devhub:file/Users/me/app/src/a%20b.ts:12:3"],
  ],
  [
    "devhub:orchestrator、devhub:escalation/4",
    ["devhub:orchestrator", "devhub:escalation/4"],
  ],
  // Not a URL: only its start, or run on from a word.
  ["https:// と www. だけ", []],
  ["xhttps://x.com/a", []],
  ["a.www.example.com", []],
  ["no url here", []],
  // A box-drawing border (a TUI's) ends it.
  ["│https://x.com/a│", ["https://x.com/a"]],
  ["`https://x.com/a`", ["https://x.com/a"]],
];

describe("URLs in text (urlText.ts)", () => {
  it.each(CORPUS)("%s", (text, expected) => {
    const found = findUrls(text);
    expect(found.map((url) => url.text)).toEqual(
      expected.map((one) => (typeof one === "string" ? one : one[0])),
    );
    expect(found.map((url) => url.href)).toEqual(
      expected.map((one) => (typeof one === "string" ? one : one[1])),
    );
    for (const url of found)
      expect(text.slice(url.start, url.end)).toBe(url.text);
  });

  it("which characters a URL may hold", () => {
    for (const ch of ["a", "~", "%", "(", "é", "ж", "ü", "٣"])
      expect(isUrlChar(ch)).toBe(true);
    for (const ch of [
      " ",
      "<",
      ">",
      '"',
      "`",
      "\t",
      "あ",
      "ア",
      "ｱ",
      "東",
      "한",
      "。",
      "（",
      "）",
      "\u3000",
      "Ａ",
      "１",
      "“",
      "…",
      "→",
      "│",
      "😀",
    ])
      expect(isUrlChar(ch)).toBe(false);
  });
});
