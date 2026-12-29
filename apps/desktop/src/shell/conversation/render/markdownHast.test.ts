/**
 * The tree an Agent's Markdown becomes (`markdownHast.ts`), held to what
 * makes it safe to draw in DevHub's own document: no element but the ones
 * Markdown makes, no event handler or style from the source, no address with
 * a scheme but the safe ones (and `devhub:`, drawn as a chip) — and the
 * worker's tree crosses to the window by copy, so it is plain data.
 */

import type { Element, Root, RootContent } from "hast";
import { describe, expect, it } from "vitest";
import { plainMarkdown } from "../../../model/markdownCode";
import { LINKS, markdownToHast, SIGILS, SOURCE_LINE } from "./markdownHast";

function elements(node: Root | RootContent): Element[] {
  const own = node.type === "element" ? [node] : [];
  const children = "children" in node ? node.children.flatMap(elements) : [];
  return [...own, ...children];
}

/** Markdown makes these, and KaTeX's math these; nothing else is drawn. */
const MARKDOWN_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "em",
  "strong",
  "del",
  "a",
  "img",
  "hr",
  "br",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "input",
  "span",
  "div",
  "sup",
  "section",
]);

describe("an Agent's Markdown, parsed in a render worker", () => {
  it("draws no HTML from the source: no script, no frame, no handler, no style", () => {
    const tree = markdownToHast(
      [
        "<script>alert(1)</script>",
        "",
        '<img src=x onerror="alert(1)">',
        "",
        '<iframe src="https://example.com"></iframe>',
        "",
        'text <span style="position:fixed;inset:0" onclick="x()">over</span> <b>bold</b>',
        "",
        "<style>body{display:none}</style>",
      ].join("\n"),
      "settled",
    );
    const tags = elements(tree).map((one) => one.tagName);
    expect(tags.filter((tag) => !MARKDOWN_TAGS.has(tag))).toEqual([]);
    expect(tags).not.toContain("img");
    for (const one of elements(tree)) {
      for (const key of Object.keys(one.properties)) {
        expect(key.toLowerCase().startsWith("on"), key).toBe(false);
        expect(key, `a ${one.tagName}'s ${key}`).not.toBe("style");
      }
    }
  });

  it("shows raw HTML as the text it was written as, so no word of it is lost", () => {
    const shown = (source: string) =>
      JSON.parse(JSON.stringify(markdownToHast(source, "settled")), (_, v) => {
        if (v?.type === "text") return v.value;
        if (v?.tagName === "br") return "⏎";
        if (Array.isArray(v?.children)) return v.children.join("");
        return v;
      });
    expect(shown("run `x` with --profile <id> (or <url>)")).toBe(
      "run x with --profile <id> (or <url>)",
    );
    expect(shown("<Button>\n  one\n</Button>")).toBe(
      "<Button>⏎  one⏎</Button>",
    );
    expect(shown("a<!-- note -->b\n\n<!-- a block -->")).toBe("ab");
    expect(shown("| a |\n| - |\n| one<br>two<br/>three |")).toContain(
      "one⏎two⏎three",
    );
  });

  it("leaves the HTML of the person's own file out of its preview", () => {
    const tree = markdownToHast('<p align="center">\n\nwords\n\n</p>', "lines");
    expect(JSON.stringify(tree)).not.toContain("center");
    expect(JSON.stringify(tree)).toContain("words");
  });

  it("empties an address of an unsafe scheme, keeps the safe ones and devhub:", () => {
    const tree = markdownToHast(
      [
        "[a](javascript:alert(1)) [b](data:text/html,<b>x</b>) [c](vbscript:x)",
        "[d](https://example.com/x) [e](mailto:a@b.c) [f](./rel/path.md) [g](devhub:agent/1)",
        "![p](javascript:alert(1)) ![q](https://example.com/p.png)",
      ].join("\n"),
      "settled",
    );
    const addresses = elements(tree)
      .filter((one) => one.tagName === "a" || one.tagName === "img")
      .map((one) => [one.tagName, one.properties.href ?? one.properties.src]);
    expect(addresses).toEqual([
      ["a", ""],
      ["a", ""],
      ["a", ""],
      ["a", "https://example.com/x"],
      ["a", "mailto:a@b.c"],
      ["a", "./rel/path.md"],
      ["a", "devhub:agent/1"],
      ["img", ""],
      ["img", "https://example.com/p.png"],
    ]);
  });

  it("is plain data, with no positions, to cross from the worker by copy", () => {
    const tree = markdownToHast("# T\n\nsome $x^2$ and `code`\n", "settled");
    expect(structuredClone(tree)).toEqual(tree);
    expect(JSON.stringify(tree)).not.toContain('"position"');
  });

  it("typesets math, and marks prose with a link candidate for the drawing (settled only)", () => {
    const settled = markdownToHast(
      "see src/main.ts and %12 here, $a+b$\n",
      "settled",
    );
    const marks = elements(settled).filter((one) => LINKS in one.properties);
    expect(marks).toHaveLength(1);
    expect(SIGILS in marks[0]!.properties).toBe(true);
    expect(
      elements(settled).some((one) =>
        (one.properties.className as string[] | undefined)?.includes("katex"),
      ),
    ).toBe(true);
    const tail = markdownToHast("see src/main.ts and %12 here\n", "unsettled");
    expect(elements(tail).filter((one) => LINKS in one.properties)).toEqual([]);
  });

  it("tags each block of a person's file with the line it starts at", () => {
    const tree = markdownToHast("# A\n\ntext\n\n- one\n- two\n", "lines");
    expect(
      elements(tree)
        .filter((one) => SOURCE_LINE in one.properties)
        .map((one) => [one.tagName, one.properties[SOURCE_LINE]]),
    ).toEqual([
      ["h1", 1],
      ["p", 3],
      ["ul", 5],
      ["li", 5],
      ["li", 6],
    ]);
  });
});

describe("plain text made Markdown (`plainMarkdown`), drawn", () => {
  it("is the text as it was, its brackets and dollars no math", () => {
    const texts = [
      "Literal['three'] is not `int`: \\(a\\) \\[b\\] $x$ $$y$$ <T>",
      "one of:\n- a_b_c\n+ d\n1. e\n2) f\n---\n===",
      "see https://example.com/a_b_c#d~e?f=1&g=*2, and x_y_",
    ];
    const words = (node: Root | RootContent): string =>
      node.type === "text"
        ? node.value
        : "children" in node
          ? node.children.map(words).join("")
          : "";
    for (const text of texts) {
      // A server ends its words with a newline, or indents them.
      for (const said of [text, `\n    ${text}\n\n`, `\t${text} \n`])
        expect(plainMarkdown(said)).toBe(plainMarkdown(text));
      const tree = markdownToHast(plainMarkdown(text), "settled");
      expect(words(tree)).toBe(text);
      expect(
        elements(tree).filter((one) => !["p", "br", "a"].includes(one.tagName)),
      ).toEqual([]);
    }
  });
});
