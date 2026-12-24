/**
 * Saying something to one subagent, from where its work is drawn.
 *
 * Offered on a subagent whose `spawns.takesMessages` is true: the adapter
 * says so from what its CLI offers (a Codex thread app-server says takes
 * direct input); and on an Agent shown in this conversation, which takes
 * messages as every Agent does. The words go to that subagent, not to the
 * Agent that started it — into its running turn, or starting one — and come
 * back like everything else, as its transcript. Its keys are the composer's
 * (`messageKeys.ts`): Return is a new line and ⌘Return sends.
 *
 * The text is cleared only once main has it; a send that fails is handed to
 * the page's root and the text stays. Not sent, it is main's to keep over a
 * pane closed and a restart (`usePartDraft`).
 */

import { withKeys } from "../../model/keyNotation";
import { useLayoutEffect, useRef, useState } from "react";
import type { ToolEntry } from "../../model/conversation";
import { draftOf, type DraftLeft, type DraftPart } from "../../model/draft";
import { useConversationActions } from "./ConversationContext";
import { SendIcon } from "./icons";
import { useMessageKeys } from "./messageKeys";
import { usePartDraft } from "./partDraft";
import { submitKeys } from "../../editor/page/personKeymap";

/** A vendor's subagent's box, where its CLI takes messages for it. */
export function SubagentMessage({ entry }: { readonly entry: ToolEntry }) {
  const { instruct } = useConversationActions();
  if (entry.spawns?.takesMessages !== true) return null;
  return (
    <SubagentMessageBox
      name={entry.spawns.label}
      part={{ kind: "subagent", call: entry.id }}
      send={(line) => instruct(entry.id, line)}
    />
  );
}

export function SubagentMessageBox({
  name,
  part,
  send,
}: {
  readonly name: string;
  /** Which of the conversation's drafts its words are. */
  readonly part: DraftPart;
  /** `left`: what its draft is without the line. */
  readonly send: (line: string, left: DraftLeft) => Promise<void>;
}) {
  return (
    <MessageField
      label={`${name} へのメッセージ`}
      placeholder={`${name} に直接メッセージ`}
      sendLabel={`${name} に送信`}
      tip="このサブエージェントに送信"
      part={part}
      send={send}
    />
  );
}

/**
 * The field under what a subagent's pane draws, and its Send, side by side. Its
 * keys and its draft are the composer's; the box is not (`MessageBox`), whose
 * toolbar under the field a line at the foot of a narrow pane has no room for:
 * what is sent here is words alone.
 */
export function MessageField({
  label,
  placeholder,
  sendLabel,
  tip,
  part,
  send,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly sendLabel: string;
  /** What Send does; its keys are said after it. */
  readonly tip: string;
  /** Which of the conversation's drafts its words are. */
  readonly part: DraftPart;
  /** `left`: what its draft is without the line. */
  readonly send: (line: string, left: DraftLeft) => Promise<void>;
}) {
  const { reportFailure } = useConversationActions();
  const [text, setText] = useState("");
  const latest = useRef(text);
  useLayoutEffect(() => {
    latest.current = text;
  });
  const { over, left } = usePartDraft(part, text, (kept, instead) => {
    setText((now) => draftOf([kept, instead ? "" : now]));
  });
  const submit = () => {
    const line = text;
    if (line.trim() === "") return;
    void send(line, left("")).then(() => {
      setText((current) => (current === line ? "" : current));
      if (latest.current === line) over();
    }, reportFailure);
  };
  const keys = useMessageKeys(submit);

  return (
    <div className="conversation-subagent-message">
      <textarea
        data-draft=""
        className="mac-field conversation-subagent-message-input"
        data-size="panel"
        aria-label={label}
        placeholder={placeholder}
        rows={1}
        value={text}
        onChange={(event) => setText(event.target.value)}
        {...keys}
      />
      <button
        type="button"
        className="mac-button conversation-send"
        data-kind={text.trim() === "" ? undefined : "primary"}
        aria-label={sendLabel}
        title={withKeys(tip, submitKeys())}
        disabled={text.trim() === ""}
        onClick={submit}
      >
        <SendIcon />
      </button>
    </div>
  );
}
