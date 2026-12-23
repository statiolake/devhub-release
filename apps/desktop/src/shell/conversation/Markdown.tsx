/**
 * An answer's Markdown, drawn.
 *
 * `react-markdown` with GitHub's extensions (tables, strikethrough, task
 * lists, autolinks). Raw HTML in the source is not drawn at all (`skipHtml`):
 * the text came out of a model, and the page will not become whatever markup
 * it chose to write. Elements are React components rather than an HTML string,
 * which is what lets a code block carry its own copy button and a link open
 * through the page's `openLink` instead of navigating this view away.
 *
 * A path in the prose or in inline code that names a file on the Agent's
 * machine is a link to it, and so is an Issue or pull request reference
 * (`LinkedText.tsx`), and in the prose (not in code) a task's `%12` and
 * an escalation's `!12` when the page knows it; one in a fenced block is code and is left alone. Only a
 * settled document is looked through: a path still being written would be
 * asked about one keystroke at a time.
 *
 * A closed block of a previewable kind — ```svg, ```mermaid, ```markdown, a
 * Marp deck (`previewKinds.ts`) — is drawn as what it says, with its source a
 * toggle away (`Preview.tsx`); one still open is code like any other. A
 * Markdown preview is this renderer again, one level deeper, and stops
 * previewing Markdown at `MAX_PREVIEW_DEPTH`.
 *
 * While the answer streams, its source is drawn as two documents: the settled
 * prefix, memoized so a delta does not parse it again, and the tail, which is
 * re-parsed on every delta and whose code is not coloured (see
 * `markdownBlocks.ts`). Once it has finished it is drawn as the one document
 * it is — a split can only ever be a streaming approximation, because a
 * reference link or a loose list can reach across it.
 */

import {
  memo,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import type { Root } from "hast";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { Components, ExtraProps } from "react-markdown";
import "katex/dist/katex.min.css";
import { CodeBlock } from "./CodeBlock";
import { FencePreview } from "./Preview";
import { FileEmbed, InlineImage, isLocalSource } from "./FileEmbed";
import { Picture } from "./Picture";
import { holdsItsBytes, RemotePicture, RemotePictures } from "./RemotePicture";
import { previewKindOfFence } from "./previewKinds";
import { useConversationActions } from "./ConversationContext";
import { settledBounds } from "./markdownBlocks";
import { IssueDocument } from "./issueLinks";
import { LinkedText } from "./LinkedText";
import { DevhubLink } from "./DevhubLink";
import { isDevhubLink } from "../../model/devhubLink";
import { issueMentions, type IssueMention } from "../../model/issueReferences";
import { Table } from "./Table";
import { pathOfHref } from "./textLinks";
import { FileHrefLink } from "./pathLinks";
import { linkMenuHandlers, urlMenu } from "./linkMenu";
import { LINKS, SIGILS, SOURCE_LINE } from "./render/markdownHast";
import { Waiting } from "../components/shell/SurfaceState";
import { useWaitSaid } from "../motion";
import { useMarkdownTree } from "./render/useRendered";

/** The syntax tree's element, as react-markdown hands it to a component. */
type Element = NonNullable<ExtraProps["node"]>;
type ElementContent = Element["children"][number];

function textOf(nodes: readonly ElementContent[]): string {
  let text = "";
  for (const node of nodes) {
    if (node.type === "text") text += node.value;
    else if (node.type === "element") text += textOf(node.children);
  }
  return text;
}

/** The info word of a `code` element: `language-ts` → `ts`. */
function languageOf(code: Element): string | undefined {
  const classes = code.properties.className;
  if (!Array.isArray(classes)) return undefined;
  for (const name of classes) {
    if (typeof name === "string" && name.startsWith("language-")) {
      return name.slice("language-".length);
    }
  }
  return undefined;
}

/**
 * A link the Agent gave, opened outside DevHub, never in place of the page —
 * or, when its target is a file rather than a page (`pathOfHref`), drawn as
 * a path in the prose is (`FileHrefLink`): a link once main has found the
 * file, else its text, marked as naming nothing — never a link that fails
 * when followed.
 */
export function ExternalLink({
  href,
  children,
}: {
  readonly href: string | undefined;
  readonly children?: ReactNode;
}) {
  const { openLink, glanceLink, reportFailure, showContextMenu, copyText } =
    useConversationActions();
  const file = href === undefined ? undefined : pathOfHref(href);
  // A file: a link only once it is found, as a path in the prose is.
  if (file !== undefined)
    return <FileHrefLink candidate={file}>{children}</FileHrefLink>;
  const menu =
    href === undefined
      ? undefined
      : linkMenuHandlers(
          () => urlMenu(href, { openLink, copyText }),
          showContextMenu,
          reportFailure,
        );
  return (
    <a
      href={href}
      data-href={href}
      onClick={(event) => {
        // The view is the Agents page; following a link in place would
        // replace it with the link's page.
        event.preventDefault();
        // Alt held: over this pane, to glance at it (`glanceLink`).
        if (href)
          void (
            event.altKey && glanceLink !== undefined
              ? glanceLink(href)
              : openLink(href)
          ).catch(reportFailure);
      }}
      onContextMenu={menu?.onContextMenu}
      onKeyDown={menu?.onKeyDown}
    >
      {children}
    </a>
  );
}

/** The source line a block was tagged with, as a prop to pass on. */
function sourceLineOf(node: Element | undefined): {
  "data-source-line"?: number;
} {
  const line = node?.properties[SOURCE_LINE];
  return typeof line === "number" ? { "data-source-line": line } : {};
}

/**
 * A block the renderer draws as a component of its own (a code block, a
 * table, an embed), in a box that carries its source line when it has one.
 */
function SourceBlock({
  node,
  children,
}: {
  readonly node: Element | undefined;
  readonly children: ReactNode;
}) {
  const line = sourceLineOf(node);
  if (line["data-source-line"] === undefined) return <>{children}</>;
  return (
    <div className="conversation-source-block" {...line}>
      {children}
    </div>
  );
}

function componentsFor(settled: boolean, depth: number): Components {
  const renderMarkdown = (source: string) => (
    <MarkdownDocument source={source} settled depth={depth + 1} />
  );
  return {
    // A fenced or indented block: `pre > code`. Inline code stays `code`.
    pre({ node }) {
      const code = node?.children.find(
        (child): child is Element =>
          child.type === "element" && child.tagName === "code",
      );
      const text = code ? textOf(code.children) : "";
      const source = text.endsWith("\n") ? text.slice(0, -1) : text;
      const info = code ? languageOf(code) : undefined;
      // Drawn only once its fence has closed: until then it is code.
      const kind = settled
        ? previewKindOfFence(info, source, depth)
        : undefined;
      if (kind !== undefined) {
        return (
          <SourceBlock node={node}>
            <FencePreview
              kind={kind}
              code={source}
              info={info}
              depth={depth}
              renderMarkdown={renderMarkdown}
            />
          </SourceBlock>
        );
      }
      return (
        <SourceBlock node={node}>
          <CodeBlock code={source} info={info} settled={settled} />
        </SourceBlock>
      );
    },
    span({ node, children, className, style }) {
      // Raw HTML is skipped, so every span is one `rehypeLinks` or KaTeX made.
      if (node === undefined || !(LINKS in node.properties))
        return (
          <span className={className} style={style}>
            {children}
          </span>
        );
      return (
        <LinkedText
          text={textOf(node.children)}
          sigils={SIGILS in node.properties}
        />
      );
    },
    // A paragraph that is one image of a file on the Agent's machine is that
    // file, embedded (`FileEmbed.tsx`).
    p({ node, children }) {
      const only = node?.children.filter(
        (child) => !(child.type === "text" && child.value.trim() === ""),
      );
      const image = only?.length === 1 ? only[0] : undefined;
      if (
        settled &&
        image?.type === "element" &&
        image.tagName === "img" &&
        typeof image.properties.src === "string" &&
        isLocalSource(image.properties.src)
      ) {
        const path = pathOfHref(image.properties.src)?.path;
        if (path !== undefined) {
          return (
            <SourceBlock node={node}>
              <FileEmbed
                path={path}
                alt={
                  typeof image.properties.alt === "string"
                    ? image.properties.alt
                    : ""
                }
                depth={depth}
                renderMarkdown={renderMarkdown}
              />
            </SourceBlock>
          );
        }
      }
      return <p {...sourceLineOf(node)}>{children}</p>;
    },
    // An image of a file inside a line of text or a table cell is drawn in
    // place from the file's bytes, when it is a picture (`InlineImage`), and
    // is a link to the file otherwise; any other is drawn as it always was.
    img({ src, alt }) {
      if (typeof src === "string" && isLocalSource(src)) {
        const link = <ExternalLink href={src}>{alt || src}</ExternalLink>;
        const path = pathOfHref(src)?.path;
        if (!settled || path === undefined) return link;
        return <InlineImage path={path} alt={alt ?? ""} fallback={link} />;
      }
      if (typeof src !== "string") return null;
      // Its size is not known until it is decoded, so it is drawn in a box of
      // a fixed shape (`Picture.tsx`); one from the web, once asked for.
      return holdsItsBytes(src) ? (
        <Picture src={src} alt={alt ?? ""} boxed />
      ) : (
        <RemotePicture src={src} alt={alt ?? ""} />
      );
    },
    a({ href, children }) {
      // A place inside DevHub (`model/devhubLink.ts`): a chip that goes
      // there, never a link out.
      if (href !== undefined && isDevhubLink(href))
        return <DevhubLink href={href}>{children}</DevhubLink>;
      return <ExternalLink href={href}>{children}</ExternalLink>;
    },
    table({ node, children }) {
      // Wide tables scroll inside their own box rather than widening the
      // transcript, and copy as CSV (`Table.tsx`).
      return (
        <SourceBlock node={node}>
          <Table>{children}</Table>
        </SourceBlock>
      );
    },
  };
}

/** The components of each depth, made once: a new object would redraw every block. */
const COMPONENTS = new Map<string, Components>();

function componentsAt(settled: boolean, depth: number): Components {
  const key = `${settled}:${depth}`;
  let components = COMPONENTS.get(key);
  if (components === undefined) {
    components = componentsFor(settled, depth);
    COMPONENTS.set(key, components);
  }
  return components;
}

/** A tree, drawn with the components of its depth. */
function drawn(tree: Root, settled: boolean, depth: number): ReactNode {
  return toJsxRuntime(tree, {
    Fragment,
    jsx,
    jsxs,
    components: componentsAt(settled, depth),
    ignoreInvalidStyle: true,
    passKeys: true,
    passNode: true,
  });
}

/** A document whose tree is being made: its source, as text. */
function MarkdownSource({ source }: { readonly source: string }) {
  return <div className="conversation-markdown-source">{source}</div>;
}

/**
 * What stands where a document will be while its first tree is made:
 *
 * - `source`: its text, on screen and findable from the first frame (an
 *   answer kept in a conversation);
 * - `joins`: nothing, as it joins blocks already drawn (a streaming
 *   answer's), rather than a frame of its marks (`###`), and its source once
 *   the wait is long (`useWaitSaid`);
 * - `wait`: the one wait, for a drawing beside its source or of a moment
 *   (the Editor's preview and its float): never its source, which would be
 *   the wrong picture first.
 */
type Until = "source" | "joins" | "wait";

function Undrawn({
  source,
  until,
}: {
  readonly source: string;
  readonly until: Until;
}) {
  const late = useWaitSaid(until === "joins");
  if (until === "wait") return <Waiting line label="Markdown を描画中…" />;
  return until === "joins" && !late ? null : <MarkdownSource source={source} />;
}

/**
 * One Markdown document, drawn. `depth` is how many Markdown previews it is
 * inside: 0 for an answer, 1 for a ```markdown block's preview.
 *
 * Its tree is made in a render worker (`render/renderService.ts`); `until`
 * is what stands before the first one arrives, and a document whose source
 * changed stays drawn as it was until its new tree is there.
 */
export const MarkdownDocument = memo(function MarkdownDocument({
  source,
  settled,
  depth = 0,
  sourceLines = false,
  until = "source",
}: {
  readonly source: string;
  readonly settled: boolean;
  readonly depth?: number;
  /**
   * Tag each block with the source line it starts at (`data-source-line`):
   * a drawing scrolled with its source. Line numbers are of `source` as
   * given: such a source is the person's own file, taken as remark-math
   * reads it, without `normalizeMath` (which can add lines: a one-line
   * `$$…$$` becomes a block of three).
   */
  readonly sourceLines?: boolean;
  readonly until?: Until;
}) {
  const tree = useMarkdownTree(
    source,
    !settled ? "unsettled" : sourceLines ? "lines" : "settled",
    true,
  );
  if (tree === undefined) return <Undrawn source={source} until={until} />;
  return <>{drawn(tree, settled, depth)}</>;
});

/**
 * What a streaming answer has settled into so far (`markdownBlocks.ts`):
 * where its settled prefix ends, each settled block drawn once, and the
 * Issue mentions in them.
 */
interface Settled {
  readonly prefix: string;
  readonly blocks: readonly ReactElement[];
  readonly mentions: readonly IssueMention[];
}

const NOTHING_SETTLED: Settled = { prefix: "", blocks: [], mentions: [] };

/**
 * A streaming answer's blocks, kept from one delta to the next. An answer
 * grows at its end and nowhere else, so a delta reads only what came after
 * the last settled block, and a block that settles is drawn once and stays
 * the same element: a delta costs the tail, never the answer so far. A
 * source that did not grow from the one before (another answer in the same
 * place) is read from its start.
 */
function useSettled(source: string): Settled {
  const kept = useRef<Settled>(NOTHING_SETTLED);
  let settled = kept.current;
  if (!source.startsWith(settled.prefix)) settled = NOTHING_SETTLED;
  const bounds = settledBounds(source, settled.prefix.length);
  if (bounds.length > 0) {
    const blocks = [...settled.blocks];
    const mentions = [...settled.mentions];
    let start = settled.prefix.length;
    for (const end of bounds) {
      const block = source.slice(start, end);
      blocks.push(
        <MarkdownDocument
          key={blocks.length}
          source={block}
          settled
          until="joins"
        />,
      );
      // A mention is a word, and no word crosses a block's edge (a block
      // ends at a line's end): the blocks' mentions are the prefix's.
      mentions.push(...issueMentions(block));
      start = end;
    }
    settled = { prefix: source.slice(0, start), blocks, mentions };
  }
  kept.current = settled;
  return settled;
}

/**
 * A streaming answer's source as the blocks it has settled into, each its
 * own document (so a delta makes one new block's tree, never the whole
 * prefix's again), and the tail still being written: the one block a delta
 * draws again.
 */
function StreamingMarkdown({
  source,
  streaming,
}: {
  readonly source: string;
  /** False once it has finished, while its whole tree is being made. */
  readonly streaming: boolean;
}) {
  const settled = useSettled(source);
  const tail = source.slice(settled.prefix.length);
  const tailMentions = useMemo(() => issueMentions(tail), [tail]);
  const mentions = useMemo(
    () => [...settled.mentions, ...tailMentions],
    [settled.mentions, tailMentions],
  );
  // One list, the tail last under the key it keeps once it settles: the
  // block it becomes is the element it was, never drawn anew.
  const blocks =
    tail.length === 0
      ? settled.blocks
      : [
          ...settled.blocks,
          <MarkdownDocument
            key={settled.blocks.length}
            source={tail}
            settled={!streaming}
            until="joins"
          />,
        ];
  return (
    <div
      className="conversation-markdown"
      data-streaming={streaming || undefined}
    >
      <IssueDocument mentions={mentions}>{blocks}</IssueDocument>
    </div>
  );
}

export function Markdown({
  source,
  streaming,
  until = "source",
}: {
  readonly source: string;
  readonly streaming: boolean;
  /** What stands before one that never streamed is drawn. */
  readonly until?: Until;
}) {
  // Once finished it is drawn as the one document it is — a split can only
  // ever be a streaming approximation, because a reference link or a loose
  // list can reach across it. The blocks it streamed as stay drawn until that
  // tree is there; one that never streamed here has no blocks, and asks for
  // the one tree only.
  const whole = useMarkdownTree(streaming ? undefined : source, "settled");
  const streamed = useRef(streaming);
  if (streaming) streamed.current = true;
  const mentions = useMemo(
    () => (streaming ? [] : issueMentions(source)),
    [source, streaming],
  );
  if (streaming || (whole === undefined && streamed.current))
    return (
      <RemotePictures>
        <StreamingMarkdown source={source} streaming={streaming} />
      </RemotePictures>
    );
  // One document: a bare `#12` anywhere in it is read by the whole of it.
  return (
    <div className="conversation-markdown">
      {whole === undefined ? (
        <Undrawn source={source} until={until} />
      ) : (
        <IssueDocument mentions={mentions}>
          {drawn(whole, true, 0)}
        </IssueDocument>
      )}
    </div>
  );
}
