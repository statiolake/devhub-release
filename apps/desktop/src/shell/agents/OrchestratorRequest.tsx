/**
 * A task from the person, in their words (`docs/orchestrator.md`,
 * "Requests"). `Cmd+Q +` ("Orchestrator: New Request…" in the command
 * line and the palette) opens a small composer at the board's top — the
 * conversation composer's box — that sends with `field:submit` (or its button)
 * and closes with Esc, giving the keyboard back to the board. Sent, it is
 * a 待機 task on the board at once (its title the first line, its words
 * kept with it), and the words go to the orchestrator as the person's own
 * message (held only while the mode is off).
 */

import { BusyGlyph } from "../components/BusyGlyph";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { shellBridge } from "../window/bridge";
import { submitsField, submitKeys } from "../../editor/page/personKeymap";
import { Answers } from "../components/shell/Answers";

export function RequestComposer({
  onSend,
  onClose,
}: {
  readonly onSend: (text: string) => Promise<void>;
  /** Closed: the keys go back to the board. */
  readonly onClose: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  const field = useRef<HTMLTextAreaElement>(null);
  // `Cmd+Q +` from anywhere: main has shown the screen; the composer opens.
  useEffect(() => {
    const subscribe = shellBridge().onOpenOrchestratorRequest;
    if (typeof subscribe !== "function") return undefined;
    return subscribe(() => {
      setOpen(true);
    });
  }, []);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  const close = () => {
    setOpen(false);
    setFailure(undefined);
    onClose();
  };
  const send = () => {
    const words = text.trim();
    if (words === "" || sending) return;
    setSending(true);
    setFailure(undefined);
    onSend(words)
      .then(() => {
        setText("");
        setSending(false);
        close();
      })
      .catch((error: unknown) => {
        setSending(false);
        setFailure(error instanceof Error ? error.message : String(error));
      });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (submitsField(event.nativeEvent)) {
      event.preventDefault();
      send();
    }
  };
  if (!open) return null;
  return (
    <div
      id="orchestrator-request-composer"
      className="orchestrator-request-composer"
      role="dialog"
      aria-label="新規リクエスト"
    >
      <p className="orchestrator-request-hint">
        リーダーへの依頼。送ると同時にタスクとして登録され、ボードに表示されて追跡できます。
      </p>
      <div className="mac-field-box conversation-composer-box orchestrator-request-box">
        <textarea
          ref={field}
          className="conversation-composer-input orchestrator-request-input"
          aria-label="リクエスト"
          placeholder="例: 請求書の CSV の文字化けを見つけて直す"
          rows={3}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {failure === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          {failure}
        </p>
      )}
      <div className="orchestrator-request-actions">
        <span className="orchestrator-request-keys">
          {submitKeys()} で送信 · Esc で閉じる
        </span>
        <Answers
          by={{
            cancel: (
              <button
                type="button"
                className="mac-button"
                data-kind="quiet"
                onClick={close}
              >
                キャンセル
              </button>
            ),
            default: (
              <button
                type="button"
                className="mac-button"
                data-kind="primary"
                data-busy={sending ? "" : undefined}
                aria-busy={sending || undefined}
                disabled={text.trim() === "" || sending}
                onClick={send}
              >
                <BusyGlyph>送信</BusyGlyph>
              </button>
            ),
          }}
        />
      </div>
    </div>
  );
}
