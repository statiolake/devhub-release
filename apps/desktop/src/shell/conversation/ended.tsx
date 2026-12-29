/**
 * The conversation of an Agent that has ended, open to be read: a task's,
 * read from its CLI's stored session (`agents/EndedConversation`), and an
 * Agent shown in another's conversation that ended while the person read it
 * there, on what the page held of it (`agents/ConversationPane`). Both are
 * the surface a live one is drawn by, with a bar where the composer would
 * be; what they may do and say is here.
 */

import type { ReactNode } from "react";
import { Refusal } from "../../model/refusal";
import { STOPPED_WORD } from "../../model/stoppedAgent";
import { shellBridge } from "../window/bridge";
import type { ConversationActions } from "./ConversationContext";
import { noAgentActions } from "./agentAsks";
import { pageActions } from "./pageActions";

/** Where the composer would be: that it has ended, and what can be done about it. */
export function EndedBar({
  words,
  children,
}: {
  readonly words: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="conversation-composer" role="status">
      <div className="conversation-ended">
        <span className="conversation-ended-words">{words}</span>
        {children}
      </div>
    </div>
  );
}

/**
 * What can still be done with the conversation of Agent `name`: copy from it
 * and open its web links. What needs the Agent running is refused, saying it
 * has ended.
 */
export function endedActions(
  name: string,
  reportFailure: (error: unknown) => void,
): ConversationActions {
  const cannotRun = () =>
    Promise.reject(
      new Refusal(`${name} は${STOPPED_WORD}のため、実行できません。`),
    );
  return {
    ...noAgentActions(cannotRun),
    ...pageActions(),
    openLink: (url, where) => shellBridge().openLink(url, undefined, where),
    // Its files are where it ran, which only the running Agent reads: a file
    // not drawn yet says so.
    filesGone: `${name} が${STOPPED_WORD}のため、このファイルは読めません。`,
    openFile: cannotRun,
    reportFailure,
  };
}
