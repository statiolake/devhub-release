import { memo, type CSSProperties, type ReactNode } from "react";
import { CopyButton } from "./CopyButton";
import { HeaderName } from "./PreviewFigure";
import { grammarFor } from "./highlight";
import { useColouring } from "./render/useRendered";

/**
 * One fenced code block of an answer.
 *
 * `settled` says the fence has closed (see `markdownBlocks.ts`). Until it has,
 * the block is plain monospace; once it has, it is coloured — in a render
 * worker (`render/renderService.ts`), and drawn plain until the colouring
 * arrives, so the text is on screen and findable from the first frame
 * either way.
 *
 * A failure to colour (a chunk that would not load) is not caught here: the
 * rejection reaches the page's root handler, and the block stays plain.
 */
export const CodeBlock = memo(function CodeBlock({
  code,
  info,
  settled,
  actions,
}: {
  readonly code: string;
  readonly info: string | undefined;
  readonly settled: boolean;
  /** More buttons in the header, before the copy: a diagram's "Show diagram". */
  readonly actions?: ReactNode;
}) {
  const grammar = settled ? grammarFor(info) : undefined;
  const lines = useColouring(code, grammar);

  const language = info?.trim().split(/\s+/, 1)[0];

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
                  {line.map((token, at) =>
                    token.light === undefined && token.dark === undefined ? (
                      token.text
                    ) : (
                      <span
                        key={at}
                        style={
                          {
                            "--code-light": token.light ?? "currentColor",
                            "--code-dark": token.dark ?? "currentColor",
                          } as CSSProperties
                        }
                      >
                        {token.text}
                      </span>
                    ),
                  )}
                  {index < lines.length - 1 ? "\n" : null}
                </span>
              ))}
        </code>
      </pre>
    </div>
  );
});
