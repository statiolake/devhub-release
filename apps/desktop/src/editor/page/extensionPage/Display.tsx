/**
 * A page's display components: `markdown`, `text`, `badge`,
 * `progress` and `kbd`, in the UI font and the page's colours. Nothing here
 * takes the keys. A `markdown` is GitHub-flavoured and its raw HTML is
 * dropped (`skipHtml`: the text is the part's); a link is drawn, not
 * followed (a click would navigate the renderer), and an image is its alt
 * text; only code is monospace.
 */

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  BadgeNode,
  KbdNode,
  MarkdownNode,
  ProgressNode,
  Role,
  TextNode,
} from "../../../../../../packages/extension-api/devhub";
import { displayKeys } from "../../../model/keyNotation";
import { remarkUrls } from "../../../shell/conversation/remarkUrls";

const REMARK_PLUGINS = [remarkGfm, remarkUrls];

const COMPONENTS = {
  a: ({ href, children }: { href?: string; children?: React.ReactNode }) => (
    <span className="devhub-extension-page-link" title={href}>
      {children}
    </span>
  ),
  img: ({ alt }: { alt?: string }) => <span>{alt}</span>,
};

export function MarkdownView({ node }: { readonly node: MarkdownNode }) {
  return (
    <div className="devhub-extension-page-markdown">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        skipHtml
        components={COMPONENTS}
      >
        {node.text}
      </ReactMarkdown>
    </div>
  );
}

export function TextView({ node }: { readonly node: TextNode }) {
  return (
    <p className="devhub-extension-page-paragraph" data-tone={node.tone}>
      {node.text}
    </p>
  );
}

/** A badge's tone as a flag's: a severity or a change is one of the flag's two, what is added or marked the accent. */
const FLAG_TONE: Partial<Record<Role, "danger" | "warning" | "accent">> = {
  error: "danger",
  removed: "danger",
  warning: "warning",
  changed: "warning",
  added: "accent",
  accent: "accent",
};

export function BadgeView({ node }: { readonly node: BadgeNode }) {
  return (
    <div className="devhub-extension-page-flow">
      <span
        className="mac-flag"
        data-tone={node.tone === undefined ? undefined : FLAG_TONE[node.tone]}
      >
        {node.text}
      </span>
    </div>
  );
}

export function ProgressView({ node }: { readonly node: ProgressNode }) {
  const value =
    node.value === undefined ? undefined : Math.max(0, Math.min(1, node.value));
  return (
    <div className="devhub-extension-page-progress">
      {node.label === undefined ? null : (
        <div className="devhub-extension-page-dim">{node.label}</div>
      )}
      <div
        className="mac-progress"
        role="progressbar"
        aria-label={node.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={
          value === undefined ? undefined : Math.round(value * 100)
        }
      >
        <div
          className="mac-progress-bar"
          data-indeterminate={value === undefined ? "" : undefined}
          style={
            value === undefined
              ? undefined
              : { width: `${String(value * 100)}%` }
          }
        />
      </div>
    </div>
  );
}

export function KbdView({ node }: { readonly node: KbdNode }) {
  return (
    <div className="devhub-extension-page-flow">
      {displayKeys(node.keys)
        .split(" ")
        .map((label, index) => (
          <kbd key={`${label}-${String(index)}`} className="mac-keycap">
            {label}
          </kbd>
        ))}
    </div>
  );
}
