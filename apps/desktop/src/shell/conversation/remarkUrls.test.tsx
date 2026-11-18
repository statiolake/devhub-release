// @vitest-environment jsdom

/**
 * Bare URLs in Markdown found by DevHub's rule (`model/urlText.ts`), after
 * remark-gfm: Japanese and full-width brackets end one, Markdown's own links
 * and code are left as they are.
 */

import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { remarkUrls } from "./remarkUrls";

/** The links drawn from `source`: each as [its text, its href]. */
function links(source: string): [string, string][] {
  const html = renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkUrls]}
      urlTransform={(url) => url}
    >
      {source}
    </ReactMarkdown>,
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  return [...doc.querySelectorAll("a")].map((a) => [
    a.textContent ?? "",
    a.getAttribute("href") ?? "",
  ]);
}

/** As Markdown opens it: percent-encoded. */
const TOKYO = "https://ja.wikipedia.org/wiki/%E6%9D%B1%E4%BA%AC";

const u = (url: string): [string, string] => [url, url];

describe("bare URLs in Markdown (remarkUrls)", () => {
  it.each<[string, [string, string][]]>([
    ["https://example.com/fooを参照", [u("https://example.com/foo")]],
    ["https://example.com/foo を参照", [u("https://example.com/foo")]],
    ["詳細はhttps://example.com/fooを参照。", [u("https://example.com/foo")]],
    [
      "（https://github.com/acme/app/pull/12）",
      [u("https://github.com/acme/app/pull/12")],
    ],
    ["(https://x.com/a)", [u("https://x.com/a")]],
    [
      "(https://en.wikipedia.org/wiki/Foo_(bar))",
      [u("https://en.wikipedia.org/wiki/Foo_(bar)")],
    ],
    [
      "「https://x.com/a」と「https://x.com/b」",
      [u("https://x.com/a"), u("https://x.com/b")],
    ],
    ["**https://x.com/a**を見て", [u("https://x.com/a")]],
    [
      "https://ja.wikipedia.org/wiki/東京",
      [u("https://ja.wikipedia.org/wiki/")],
    ],
    [
      "www.example.com/aを参照",
      [["www.example.com/a", "http://www.example.com/a"]],
    ],
    ["mail me@example.com", [["me@example.com", "mailto:me@example.com"]]],
    // Markdown's own links are whole, a raw Japanese path included.
    [
      "<https://ja.wikipedia.org/wiki/東京>を参照",
      [["https://ja.wikipedia.org/wiki/東京", TOKYO]],
    ],
    ["[東京](https://ja.wikipedia.org/wiki/東京)を参照", [["東京", TOKYO]]],
    ["[https://x.com/a](https://x.com/a)を参照", [u("https://x.com/a")]],
    ["[t][r]\n\n[r]: https://x.com/r", [["t", "https://x.com/r"]]],
    // Code is code.
    ["`https://x.com/a` と ```https://x.com/b```", []],
    ["```\nhttps://x.com/a\n```", []],
    // A bare devhub: link is a link (drawn as its chip by the page).
    ["devhub:task/12を見て", [u("devhub:task/12")]],
    ["| a | b |\n| - | - |\n| https://x.com/aを | x |", [u("https://x.com/a")]],
  ])("%s", (source, expected) => {
    expect(links(source)).toEqual(expected);
  });
});
