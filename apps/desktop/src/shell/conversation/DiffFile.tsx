/**
 * A file's change, drawn wherever a conversation shows one: what a tool call
 * or a request changes (`FileDiffs`), and a diff somebody wrote
 * (`DiffPreview.tsx`). A line looks the same in both: numbered as its hunk
 * says, the removed on red and the added on green, in the colours of the
 * file's language where DevHub colours it (`highlight.ts`).
 */

import { useMemo, type CSSProperties, type ReactNode } from "react";
import type { FileDiff } from "../../model/conversation";
import { shownPath } from "../../model/toolCallWords";
import { PathLabel } from "../components/shell/PathLabel";
import { useAgentCwd } from "./ConversationContext";
import { grammarFor, type Token } from "./highlight";
import { diffRows, patchSides, splitRows, type PatchRow } from "./patch";
import { PathLink } from "./pathLinks";
import { extensionOf } from "./previewKinds";
import { useColouring } from "./render/useRendered";

function Tokens({
  text,
  tokens,
}: {
  readonly text: string;
  readonly tokens: readonly Token[] | undefined;
}) {
  if (tokens === undefined) return <>{text}</>;
  return (
    <>
      {tokens.map((token, at) =>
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
    </>
  );
}

/** A line's number in the file before or after, where the diff has any to give. */
function LineNumber({ at }: { readonly at: number | undefined }) {
  return (
    <span className="conversation-diff-number" aria-hidden="true">
      {at ?? ""}
    </span>
  );
}

/**
 * One file's change under its header (`children`: its name, and what is said
 * of it), a row for each line, a long one wrapping under itself rather than
 * running off to the side; inline, or side by side (`split`: old on the left,
 * new on the right).
 *
 * A diff whose hunks say no numbers (`@@` alone: made from a call's input, or
 * written so) has no number columns, and its first `@@` says nothing: only a
 * later one is kept, as the rule between two hunks.
 */
export function DiffFile({
  path,
  hunks,
  split = false,
  instead,
  children,
}: {
  readonly path: string;
  /** The hunks, as unified diff lines; empty, `instead` is under the header. */
  readonly hunks: string;
  readonly split?: boolean;
  readonly instead?: ReactNode;
  readonly children: ReactNode;
}) {
  const { rows, numbered, oldText, newText } = useMemo(() => {
    const sides = patchSides(hunks);
    const numbered = sides.rows.some(
      (row) => row.old !== undefined || row.new !== undefined,
    );
    return {
      ...sides,
      numbered,
      rows: numbered
        ? sides.rows
        : sides.rows.filter((row, at) => at > 0 || row.kind !== "hunk"),
    };
  }, [hunks]);
  const grammar = grammarFor(extensionOf(path).slice(1));
  const oldColours = useColouring(oldText, grammar);
  const newColours = useColouring(newText, grammar);

  const text = (row: PatchRow, side: "old" | "new"): ReactNode => {
    const at = side === "old" ? row.oldAt : row.newAt;
    const colours = side === "old" ? oldColours : newColours;
    return (
      <>
        {row.text.slice(0, 1)}
        <Tokens
          text={row.text.slice(1)}
          tokens={at === undefined ? undefined : colours?.[at]}
        />
      </>
    );
  };
  const hunk = (words: string) => (
    <span className="conversation-diff-text">{numbered ? words : ""}</span>
  );

  return (
    <div className="conversation-diff-file">
      <div className="conversation-diff-path">{children}</div>
      {hunks === "" ? (
        instead
      ) : (
        <div
          className="conversation-diff-lines"
          data-split={split ? "" : undefined}
          data-unnumbered={numbered ? undefined : ""}
        >
          {split
            ? splitRows(rows).map((row, at) =>
                row.hunk !== undefined ? (
                  <div
                    key={at}
                    className="conversation-diff-line"
                    data-line="hunk"
                  >
                    {hunk(row.hunk)}
                  </div>
                ) : (
                  <div key={at} className="conversation-diff-pair">
                    {([row.left, row.right] as const).map((half, side) => (
                      <div
                        key={side}
                        className="conversation-diff-line"
                        data-line={half?.kind ?? "empty"}
                      >
                        {numbered ? (
                          <LineNumber at={side === 0 ? half?.old : half?.new} />
                        ) : null}
                        <span className="conversation-diff-text">
                          {half === undefined
                            ? null
                            : text(half, side === 0 ? "old" : "new")}
                        </span>
                      </div>
                    ))}
                  </div>
                ),
              )
            : rows.map((row, at) => (
                <div
                  key={at}
                  className="conversation-diff-line"
                  data-line={row.kind}
                >
                  {numbered ? (
                    <>
                      <LineNumber at={row.old} />
                      <LineNumber at={row.new} />
                    </>
                  ) : null}
                  {row.kind === "hunk" ? (
                    hunk(row.text)
                  ) : (
                    <span className="conversation-diff-text">
                      {text(row, row.kind === "remove" ? "old" : "new")}
                    </span>
                  )}
                </div>
              ))}
        </div>
      )}
    </div>
  );
}

/**
 * What a call or a request changes, file by file: each file's path (relative
 * to the Agent's directory when inside it) is a link to it at its first
 * changed hunk.
 */
export function FileDiffs({ files }: { readonly files: readonly FileDiff[] }) {
  const cwd = useAgentCwd();
  return (
    <div className="conversation-diff">
      {files.map((file, index) => {
        const line = diffRows(file.unifiedDiff).find(
          (row) => row.new !== undefined,
        )?.new;
        return (
          <DiffFile
            key={`${index}:${file.path}`}
            path={file.path}
            hunks={file.unifiedDiff}
          >
            <PathLink
              candidate={{
                path: file.path,
                range:
                  line === undefined
                    ? undefined
                    : { kind: "line", line, column: 1 },
              }}
            >
              <PathLabel path={shownPath(file.path, cwd)} whole={file.path} />
            </PathLink>
          </DiffFile>
        );
      })}
    </div>
  );
}
