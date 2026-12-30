/**
 * Text from the conversation with its links drawn: each file path that names a
 * file (`pathLinks.tsx`), each GitHub Issue or pull request reference
 * (`issueLinks.tsx`) and, with `sigils`, each task and escalation
 * (`RefLink.tsx`), found in one pass over it (`textLinks.ts`).
 *
 * Drawn wherever the Agent points at something: its prose and inline code once
 * its block has settled, a tool call's title and its output, and a diff's file
 * header.
 */

import { useMemo } from "react";
import { textParts } from "../../model/textParts";
import { IssueLink, useIssueTargets } from "./issueLinks";
import { PathLink } from "./pathLinks";
import { RefLink } from "./RefLink";
import { linkSpans } from "./textLinks";

/**
 * `sigils`: in an Agent's prose only, not in code or a command's output, where
 * `%12` is tmux's pane and `!12` the shell's history.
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
  return (
    <>
      {textParts(text, spans).map((span) => {
        if (typeof span === "string") return span;
        const shown = text.slice(span.start, span.end);
        switch (span.kind) {
          case "path":
            return (
              <PathLink key={span.start} candidate={span}>
                {shown}
              </PathLink>
            );
          case "task":
          case "escalation":
            return (
              <RefLink key={span.start} to={span}>
                {shown}
              </RefLink>
            );
          case "issue":
            return (
              <IssueLink key={span.start} target={targets.get(span.start)}>
                {shown}
              </IssueLink>
            );
        }
      })}
    </>
  );
}
