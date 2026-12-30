/**
 * A page's display components (`docs/extensions.md` "Splits, forms and
 * tables"). None takes the keys.
 */

import { clamp } from "../../../model/clamp";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  BadgeNode,
  KbdNode,
  MarkdownNode,
  ProgressNode,
  TextNode,
} from "../../../../../../packages/extension-api/devhub";
import { displayKeys } from "../../../model/keyNotation";
import { TONES, toneStyle } from "./tone";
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

/** The text is an extension's, or what it read somewhere: nothing in it acts. */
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
    <p className="devhub-extension-page-paragraph" style={toneStyle(node.tone)}>
      {node.text}
    </p>
  );
}

export function BadgeView({ node }: { readonly node: BadgeNode }) {
  return (
    <div className="devhub-extension-page-flow">
      <span
        className="mac-flag"
        data-tone={node.tone === undefined ? undefined : TONES[node.tone].flag}
        style={toneStyle(node.tone)}
      >
        {node.text}
      </span>
    </div>
  );
}

export function ProgressView({ node }: { readonly node: ProgressNode }) {
  const value = node.value === undefined ? undefined : clamp(node.value, 0, 1);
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
