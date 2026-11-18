/**
 * The URLs of a Markdown document's prose, found by DevHub's rule
 * (`model/urlText.ts`) instead of remark-gfm's: GitHub's literal autolinks
 * run on through Japanese and full-width brackets
 * (`（https://…/pull/12）を参照` linked `…/pull/12）を参照`), and miss a URL
 * right after a Japanese word (`詳細はhttps://…`).
 *
 * Runs after remark-gfm. Each link remark-gfm made from bare text (an email
 * address excepted, which is left as it made it) is turned back into its
 * text, and every run of prose is then looked through with `findUrls`: a
 * `devhub:` link written bare is a link too, drawn as its chip. Markdown's
 * own links — `[text](url)`, `<url>`, a reference — and code, inline or
 * fenced, math and HTML are not looked into.
 */

import { findUrls } from "../../model/urlText";

interface Point {
  readonly offset?: number;
}

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  children?: MdNode[];
  position?: { readonly start: Point; readonly end: Point };
}

/** Nodes whose text is not prose to look through. */
const OPAQUE = new Set([
  "link",
  "linkReference",
  "definition",
  "image",
  "imageReference",
  "code",
  "inlineCode",
  "html",
  "math",
  "inlineMath",
]);

/** Whether `node` is a link remark-gfm made from a bare URL in the text. */
function isLiteralUrl(node: MdNode): boolean {
  if (node.type !== "link" || node.children?.length !== 1) return false;
  const [only] = node.children;
  if (only?.type !== "text" || only.value === undefined) return false;
  const text = only.value;
  if (node.url !== text && node.url !== `http://${text}`) return false;
  // Made by a search through the text (no position), or a token exactly as
  // long as its text: `<url>` and `[url](url)` are longer.
  const { start, end } = node.position ?? { start: {}, end: {} };
  return (
    start.offset === undefined ||
    end.offset === undefined ||
    end.offset - start.offset === text.length
  );
}

function linked(text: string): MdNode[] {
  const spans = findUrls(text);
  if (spans.length === 0) return [{ type: "text", value: text }];
  const out: MdNode[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start > at)
      out.push({ type: "text", value: text.slice(at, span.start) });
    out.push({
      type: "link",
      url: span.href,
      title: null,
      children: [{ type: "text", value: span.text }],
    });
    at = span.end;
  }
  if (at < text.length) out.push({ type: "text", value: text.slice(at) });
  return out;
}

function visit(parent: MdNode): void {
  const children = parent.children;
  if (children === undefined) return;
  // Bare URLs back to text, and adjacent text as one run.
  const runs: MdNode[] = [];
  for (const child of children) {
    const node = isLiteralUrl(child)
      ? { type: "text", value: child.children![0]!.value! }
      : child;
    const last = runs[runs.length - 1];
    if (node.type === "text" && last?.type === "text") {
      runs[runs.length - 1] = {
        type: "text",
        value: (last.value ?? "") + (node.value ?? ""),
      };
    } else runs.push(node);
  }
  const out: MdNode[] = [];
  for (const node of runs) {
    if (node.type === "text" && node.value !== undefined) {
      const parts = linked(node.value);
      // A run with no URL in it stays the node it was, its position kept.
      out.push(
        ...(parts.length === 1 && parts[0]!.type === "text" ? [node] : parts),
      );
      continue;
    }
    if (!OPAQUE.has(node.type)) visit(node);
    out.push(node);
  }
  parent.children = out;
}

/** The remark plugin. */
export function remarkUrls() {
  return (tree: MdNode) => visit(tree);
}
