/**
 * Text from the conversation with its links drawn: each file path that names
 * a file (`pathLinks.tsx`) and each GitHub Issue or pull request reference
 * (`issueLinks.tsx`) — and, in prose, each `%12` and `!12` (`RefLink.tsx`) —
 * found in one pass over it (`textLinks.ts`).
 *
 * Drawn wherever the Agent points at something: its prose and inline code
 * once its block has settled, a tool call's title and its output, and a
 * diff's file header. Not a fenced code block in an answer: that is code, and
 * a word in it that happens to be a file or a `#12` is not the Agent pointing
 * at it.
 */

import { useMemo, type ReactNode } from "react";
import { IssueLink, useIssueTargets } from "./issueLinks";
import { PathLink } from "./pathLinks";
import { RefLink } from "./RefLink";
import { linkSpans } from "./textLinks";

/**
 * `sigils`: also `%12` (a task) and `!12` (an escalation), `RefLink.tsx` —
 * in an Agent's prose only, not in code or a command's output.
 */
export function LinkedText({
  text,
  sigils = false,
}: {
  readonly text: string;
  readonly sigils?: boolean;
}) {
  const spans = useMemo(() => linkSpans(text, { sigils }), [text, sigils]);
  const targets = useIssueTargets(
    text,
    spans.some((span) => span.kind === "issue"),
  );
  if (spans.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start > at) parts.push(text.slice(at, span.start));
    const shown = text.slice(span.start, span.end);
    parts.push(
      span.kind === "path" ? (
        <PathLink key={span.start} candidate={span}>
          {shown}
        </PathLink>
      ) : span.kind === "task" || span.kind === "escalation" ? (
        <RefLink key={span.start} kind={span.kind} id={span.id}>
          {shown}
        </RefLink>
      ) : (
        <IssueLink key={span.start} target={targets.get(span.start)}>
          {shown}
        </IssueLink>
      ),
    );
    at = span.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}
