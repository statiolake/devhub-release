/**
 * An answer's Markdown, parsed: the syntax tree (`hast`) the conversation
 * draws (`Markdown.tsx`). Pure, and free of React and the DOM, so it runs in
 * the render workers (`renderWorker.ts`) and nowhere on the window's thread
 * but where no worker can (`renderService.ts`).
 *
 * GitHub's extensions (tables, strikethrough, task lists, autolinks), DevHub's
 * URLs (`remarkUrls.ts`) and math typeset by KaTeX. Raw HTML in the source is
 * its own text (`htmlAsText`): the text came out of a model, and the page will
 * not become whatever markup it chose to write, nor lose the words that only
 * look like markup (`--profile <id>`). That, and the rule a link's or a
 * picture's address is held to (`urlTransform`), is what makes an Agent's
 * Markdown safe to draw: no element comes from the source but the ones
 * Markdown itself makes, no attribute but theirs, and no address with a
 * scheme but the safe ones (`markdownHast.test.ts` holds it to that).
 */

import type { Element, ElementContent, Root, RootContent } from "hast";
import { urlAttributes } from "html-url-attributes";
import { defaultUrlTransform } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { isDevhubLink } from "../../../model/devhubLink";
import { normalizeMath } from "../mathDelimiters";
import { remarkUrls } from "../remarkUrls";
import { linkSpans } from "../textLinks";

/**
 * How a document is parsed: `settled` (its blocks are final: the links in
 * its prose are found), `unsettled` (a streaming answer's tail: none are
 * looked for yet, a path still being written would be asked about one
 * keystroke at a time), `lines` (the person's own file, each block tagged
 * with the source line it starts at, and its math taken as written).
 */
export type MarkdownMode = "settled" | "unsettled" | "lines";

/** The element a stretch of prose with a link in it is wrapped in, for `span` to draw. */
export const LINKS = "dataConversationLinks";
/** Set beside `LINKS` on prose outside inline code: `%12` and `!12` are links there. */
export const SIGILS = "dataConversationSigils";
/** The property a tagged block carries: `data-source-line` on the element. */
export const SOURCE_LINE = "dataSourceLine";

function isOpaque(el: Element): boolean {
  if (el.tagName === "pre" || el.tagName === "a") return true;
  const classes = el.properties.className;
  return Array.isArray(classes) && classes.includes("katex");
}

/**
 * Wrap every text of the document that has a link candidate in it — outside
 * a fenced block and outside a link — in a `span` the drawing draws with
 * `LinkedText`. Only the wrapping is done here; which words are links is
 * decided when it is drawn.
 */
function rehypeLinks() {
  const visit = (parent: { children: ElementContent[] }, code: boolean) => {
    parent.children = parent.children.map((child): ElementContent => {
      if (child.type === "element") {
        if (!isOpaque(child)) visit(child, code || child.tagName === "code");
        return child;
      }
      if (
        child.type !== "text" ||
        linkSpans(child.value, { sigils: !code }).length === 0
      )
        return child;
      return {
        type: "element",
        tagName: "span",
        properties: { [LINKS]: "", ...(code ? {} : { [SIGILS]: "" }) },
        children: [child],
      };
    });
  };
  return (tree: Root) => visit(tree as { children: ElementContent[] }, false);
}

/** The blocks `rehypeSourceLines` tags with the source line they start at. */
const SOURCE_BLOCKS = new Set([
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
  "table",
  "tr",
  "hr",
  "div",
]);

/** Tag every block with the source line it starts at (`data-source-line`). */
function rehypeSourceLines() {
  const visit = (parent: { children: ElementContent[] }) => {
    for (const child of parent.children) {
      if (child.type !== "element") continue;
      const line = child.position?.start.line;
      if (SOURCE_BLOCKS.has(child.tagName) && line !== undefined)
        child.properties[SOURCE_LINE] = line;
      visit(child);
    }
  };
  return (tree: Root) => visit(tree as { children: ElementContent[] });
}

// Math is typeset first so that `rehypeLinks` can leave it alone. A formula
// that does not parse (a streamed half of one) is drawn as its source.
const KATEX_OPTIONS = {
  throwOnError: false,
  strict: "ignore",
  output: "html",
  errorColor: "inherit",
} as const;

/**
 * react-markdown's own URL rule, which empties a scheme it does not know —
 * with `devhub:` kept, for a link to draw as a chip (`DevhubLink.tsx`).
 */
export function urlTransform(url: string): string {
  return isDevhubLink(url) ? url : defaultUrlTransform(url);
}

/**
 * The tree as it is drawn: every address held to `urlTransform`, and no
 * position (the drawing needs none, and a tree crosses from a worker by
 * copy).
 */
function finish(node: Root | RootContent): void {
  delete (node as { position?: unknown }).position;
  if (node.type === "element") {
    for (const key of Object.keys(node.properties)) {
      const test = (urlAttributes as Record<string, readonly string[] | null>)[
        key
      ];
      if (test === undefined) continue;
      if (test === null || test.includes(node.tagName))
        node.properties[key] = urlTransform(String(node.properties[key] ?? ""));
    }
  }
  if ("children" in node) for (const child of node.children) finish(child);
}

const lineBreak = (): Element => ({
  type: "element",
  tagName: "br",
  properties: {},
  children: [],
});

/** The nodes that hold blocks: HTML directly in one is a block of its own. */
const BLOCK_PARENTS = new Set([
  "root",
  "blockquote",
  "listItem",
  "footnoteDefinition",
]);

/**
 * Raw HTML, as what it says: a `<br>` is the line break Markdown has no other
 * word for in a table's cell, a comment is nothing, and any other tag is the
 * text it was written as. A block of HTML is a paragraph, its lines kept.
 */
function htmlAsText(
  _state: unknown,
  node: { readonly value: string },
  parent: { readonly type: string } | undefined,
): Element | ElementContent[] | undefined {
  const value = node.value.replace(/<!--[\s\S]*?(?:-->|$)/gu, "").trim();
  if (value === "") return undefined;
  const parts = value
    .split(/<br\s*\/?>|\n/iu)
    .flatMap((line, index): ElementContent[] => [
      ...(index === 0 ? [] : [lineBreak()]),
      ...(line === "" ? [] : [{ type: "text" as const, value: line }]),
    ]);
  return BLOCK_PARENTS.has(parent?.type ?? "root")
    ? { type: "element", tagName: "p", properties: {}, children: parts }
    : parts;
}

const processors = new Map<MarkdownMode, ReturnType<typeof processorFor>>();

function processorFor(mode: MarkdownMode) {
  const base = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkUrls)
    .use(remarkMath);
  // The person's own file has its source beside it: its layout's HTML is left
  // out (`allowDangerousHtml` off), not written over the document.
  if (mode === "lines")
    return base
      .use(remarkRehype)
      .use(rehypeSourceLines)
      .use(rehypeKatex, KATEX_OPTIONS)
      .use(rehypeLinks);
  const drawn = base
    .use(remarkRehype, { handlers: { html: htmlAsText } })
    .use(rehypeKatex, KATEX_OPTIONS);
  return mode === "unsettled" ? drawn : drawn.use(rehypeLinks);
}

/** `source`, parsed as `mode` says. */
export function markdownToHast(source: string, mode: MarkdownMode): Root {
  let processor = processors.get(mode);
  if (processor === undefined) {
    processor = processorFor(mode);
    processors.set(mode, processor);
  }
  // A person's own file is taken as remark-math reads it: `normalizeMath`
  // can add lines, and its line numbers are of the source as given.
  const text = mode === "lines" ? source : normalizeMath(source);
  const tree = processor.runSync(processor.parse(text)) as Root;
  finish(tree);
  return tree;
}
