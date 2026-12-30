/**
 * A `` html block, or an .html file an answer embeds, drawn as the page it is,
 * inside a frame that can do nothing but be looked at (docs/agent-gui.md,
 * "HTML pages", says what it may not do and why its height is fixed).
 */

import { kilobytes } from "../../model/amounts";
import { underPolicy } from "../../model/htmlPolicy";
import { memo, useMemo } from "react";
import { useEnlarged, Lightbox } from "./Lightbox";
import { useConversationActions } from "./ConversationContext";
import { CopyButton } from "./CopyButton";
import type { PreviewProps } from "./Preview";
import { COPY_SOURCE, headerLanguage, PreviewFigure } from "./PreviewFigure";

const HTML_PREVIEW = "HTML プレビュー";

/** What a previewed page may load: only what it carries. */
export const HTML_CSP = [
  "default-src 'none'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "style-src 'unsafe-inline' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "script-src 'none'",
].join("; ");

/** The frame's permissions: none. */
export const HTML_SANDBOX = "";

export const MAX_HTML_SOURCE = 2 * 1024 * 1024;

/**
 * `html` as the document the frame shows: the policy first — before anything
 * the page says could load — then the page, unchanged. A fragment is given a
 * document around it, in the light scheme a page has by default.
 */
export function htmlDocument(html: string): string {
  const head = `<meta charset="utf-8"><base target="_blank">`;
  const whole = /^\s*<(?:!doctype|html[\s>])/iu.test(html);
  return underPolicy(
    html,
    HTML_CSP,
    whole
      ? head
      : `${head}<style>:root{color-scheme:light;font-family:system-ui,sans-serif}</style>`,
  );
}

export function HtmlFrame({
  code,
  title,
  className,
}: {
  readonly code: string;
  readonly title: string;
  readonly className?: string;
}) {
  const document = useMemo(() => htmlDocument(code), [code]);
  // `csp` (embedded enforcement) is not in React's types; it is passed as is.
  const csp = { csp: HTML_CSP } as Record<string, string>;
  return (
    <iframe
      className={className ?? "conversation-html-frame"}
      title={title}
      sandbox={HTML_SANDBOX}
      srcDoc={document}
      referrerPolicy="no-referrer"
      loading="lazy"
      {...csp}
    />
  );
}

export const HtmlPreview = memo(function HtmlPreview({
  code,
  info,
  toggle,
}: PreviewProps) {
  const { writeClipboard } = useConversationActions();
  const tooLarge = code.length > MAX_HTML_SOURCE;
  const { enlarged, enlarge, close } = useEnlarged(!tooLarge);
  return (
    <PreviewFigure
      kind="html"
      language={headerLanguage(info, "html")}
      actions={toggle}
      copy={<CopyButton text={code} label="HTML をコピー" />}
      menu={[{ ...COPY_SOURCE, run: () => writeClipboard(code) }]}
      className="conversation-html-preview"
      enlarge={tooLarge ? undefined : enlarge}
    >
      {tooLarge ? (
        <p className="conversation-diagram-error" role="note">
          ページを表示しません: 大きすぎます（{kilobytes(code.length)}）。
        </p>
      ) : (
        <div className="conversation-html-stage">
          <HtmlFrame code={code} title={HTML_PREVIEW} />
        </div>
      )}
      {enlarged ? (
        <Lightbox label={HTML_PREVIEW} onClose={close}>
          <HtmlFrame
            code={code}
            title={`${HTML_PREVIEW}（拡大）`}
            className="conversation-html-frame conversation-lightbox-page"
          />
        </Lightbox>
      ) : null}
    </PreviewFigure>
  );
});
