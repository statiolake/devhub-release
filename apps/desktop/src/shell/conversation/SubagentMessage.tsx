/**
 * Saying something to one subagent, from where its work is drawn.
 *
 * Offered only on a subagent whose `spawns.takesMessages` is true: the
 * adapter says so from what its CLI offers (a Codex thread app-server says
 * takes direct input). The words go to that subagent, not to the Agent that
 * started it — into its running turn, or starting one — and come back like
 * everything else, as its transcript. Its keys are the composer's
 * (`messageKeys.ts`): Return is a new line and ⌘Return sends.
 *
 * The text is cleared only once main has it; a send that fails is handed to
 * the page's root and the text stays.
 */

import { useState } from "react";
import type { ToolEntry } from "../../model/conversation";
import { useConversationActions } from "./ConversationContext";
import { SendIcon } from "./icons";
import { useMessageKeys } from "./messageKeys";
import { submitKeys } from "../../editor/page/personKeymap";

export function SubagentMessage({ entry }: { readonly entry: ToolEntry }) {
  const { instruct, reportFailure } = useConversationActions();
  const [text, setText] = useState("");
  const submit = () => {
    const line = text;
    if (line.trim() === "") return;
    void instruct(entry.id, line).then(() => {
      setText((current) => (current === line ? "" : current));
    }, reportFailure);
  };
  const keys = useMessageKeys(submit);
  if (entry.spawns?.takesMessages !== true) return null;
  const label = `${entry.spawns.label} へのメッセージ`;

  return (
    <div className="conversation-subagent-message">
      <textarea
        className="mac-field conversation-subagent-message-input"
        aria-label={label}
        placeholder={`${entry.spawns.label} に直接メッセージ`}
        rows={1}
        value={text}
        onChange={(event) => setText(event.target.value)}
        {...keys}
      />
      <button
        type="button"
        className="mac-icon-button conversation-subagent-message-send"
        aria-label={`${entry.spawns.label} に送信`}
        title={`このサブエージェントに送信（${submitKeys()}）`}
        disabled={text.trim() === ""}
        onClick={submit}
      >
        <SendIcon />
      </button>
    </div>
  );
}
