/**
 * A task from the person, in their words (`docs/orchestrator.md`,
 * "Requests"). `Cmd+Q +` ("Orchestrator: New Request…" in the command
 * line and the palette) opens a small composer at the board's top — the
 * conversation composer's box — that sends with `field:submit` (or its button)
 * and closes with Esc, giving the keyboard back to the board and keeping the
 * words for when it is opened again (`docs/drafts.md`). Sent, it is
 * a 待機 task on the board at once (its title the first line, its words
 * kept with it), and the words go to the orchestrator as the person's own
 * message (held only while the mode is off).
 */

import { useEffect, useState } from "react";
import type { BoardDraftFor } from "../../model/draft";
import { failureWords } from "../failure";
import { shellBridge } from "../window/bridge";
import { useBoardDraft, useBoardDrafts } from "./boardDrafts";
import { draftHere } from "../draftBook";
import { OrchestratorSheet } from "./OrchestratorSheet";

const REQUEST: BoardDraftFor = { kind: "newRequest" };

export function RequestComposer({
  onSend,
  onClose,
}: {
  readonly onSend: (text: string) => Promise<void>;
  /** Closed: the keys go back to the board. */
  readonly onClose: () => void;
}) {
  const [open, setOpen] = useState(false);
  const kept = useBoardDrafts();
  // `Cmd+Q +` from anywhere: main has shown the screen; the composer opens.
  useEffect(() => {
    const subscribe = shellBridge().onOpenOrchestratorRequest;
    if (typeof subscribe !== "function") return undefined;
    return subscribe(() => {
      setOpen(true);
    });
  }, []);
  if (!open || !kept) return null;
  return (
    <RequestSheet
      opened={open}
      onSend={onSend}
      onClose={() => {
        setOpen(false);
        onClose();
      }}
    />
  );
}

/** The composer while it is open: what was written before is in it (`draftBook.ts`). */
function RequestSheet({
  opened,
  onSend,
  onClose,
}: {
  readonly opened: boolean;
  readonly onSend: (text: string) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [text, setText] = useState(() => draftHere(REQUEST).words);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  const { over } = useBoardDraft(REQUEST, text, setText);
  const send = () => {
    const words = text.trim();
    if (words === "" || sending) return;
    setSending(true);
    setFailure(undefined);
    onSend(words)
      .then(() => {
        setText("");
        over();
        setSending(false);
        onClose();
      })
      .catch((error: unknown) => {
        setSending(false);
        setFailure(failureWords(error));
      });
  };
  return (
    <OrchestratorSheet
      id="orchestrator-request-composer"
      opened={opened}
      label="新しいリクエスト"
      hint="リーダーへの依頼。送ると同時にタスクとして登録され、ボードに表示されて追跡できます。"
      field={{
        label: "リクエスト",
        placeholder: "例: 請求書の CSV の文字化けを見つけて直す",
        rows: 3,
      }}
      text={text}
      onText={setText}
      answer={{
        label: "送信",
        busy: sending,
        disabled: text.trim() === "" || sending,
        run: send,
      }}
      failure={failure}
      onClose={onClose}
    />
  );
}
