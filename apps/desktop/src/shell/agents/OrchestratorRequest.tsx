/** A task from the person, in their words (`docs/orchestrator.md`, "Requests"). */

import { useEffect, useState } from "react";
import type { BoardDraftFor } from "../../model/draft";
import { shellBridge } from "../window/bridge";
import { useBoardDraft, useBoardDrafts } from "./boardDrafts";
import { draftHere } from "../draftBook";
import { OrchestratorSheet, useSheetAnswer } from "./OrchestratorSheet";

const REQUEST: BoardDraftFor = { kind: "newRequest" };

export function RequestComposer({
  onSend,
  onClose,
}: {
  readonly onSend: (text: string) => Promise<void>;
  /** The keys go back to the board. */
  readonly onClose: () => void;
}) {
  const [open, setOpen] = useState(false);
  const kept = useBoardDrafts();
  // `orchestrator_request` from anywhere: main has shown the screen.
  useEffect(
    () =>
      shellBridge().onOpenOrchestratorRequest(() => {
        setOpen(true);
      }),
    [],
  );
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
  const { over } = useBoardDraft(REQUEST, text, setText);
  const { answer, give } = useSheetAnswer(over, onClose);
  const send = () => {
    const words = text.trim();
    if (words !== "") give(() => onSend(words));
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
        busy: answer.busy,
        disabled: text.trim() === "",
        run: send,
      }}
      failure={answer.failure}
      onClose={onClose}
    />
  );
}
