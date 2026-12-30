import { memo, type ReactNode } from "react";
import { CopyButton } from "./CopyButton";
import type { PreviewProps } from "./Preview";
import { HeaderName } from "./PreviewFigure";
import { grammarFor } from "./highlight";
import { fenceName } from "../../model/markdownCode";
import { useColouring } from "./render/useRendered";
import { Tokens } from "./Tokens";

/**
 * One fenced code block of an answer.
 *
 * Until `settled` (the fence has closed, `markdownBlocks.ts`) and its colouring
 * has arrived, it is plain, so the text is on screen and findable from the
 * first frame.
 *
 * A failure to colour is not caught here: the rejection reaches the page's root
 * handler, and the block stays plain.
 */
export const CodeBlock = memo(function CodeBlock({
  code,
  info,
  settled,
  actions,
}: {
  readonly settled: boolean;
  /** More buttons in the header, before the copy: a diagram's "Show diagram". */
  readonly actions?: ReactNode;
} & Pick<PreviewProps, "code" | "info">) {
  const grammar = settled ? grammarFor(info) : undefined;
  const lines = useColouring(code, grammar);

  const language = fenceName(info);

  return (
    <div className="conversation-code" data-language={language || undefined}>
      <div className="conversation-code-header">
        <HeaderName language={language} />
        <span className="conversation-code-actions">
          {actions}
          <CopyButton text={code} label="コードをコピー" />
        </span>
      </div>
      <pre data-highlighted={lines !== undefined || undefined}>
        <code>
          {lines === undefined
            ? code
            : lines.map((line, index) => (
                <span className="conversation-code-line" key={index}>
                  <Tokens tokens={line} />
                  {index < lines.length - 1 ? "\n" : null}
                </span>
              ))}
        </code>
      </pre>
    </div>
  );
});
