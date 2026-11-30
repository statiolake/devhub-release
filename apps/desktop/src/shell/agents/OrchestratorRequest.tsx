/**
 * The board header's +: a task from the person, in their words
 * (`docs/orchestrator.md`, "Requests: the board's +"). A click on +, or
 * `Cmd+Q +` ("Orchestrator: New Request…" in the palette), opens a small
 * composer under the header — the conversation composer's box — that sends
 * with ⌘Return (or its button) and closes with Esc, giving the keyboard back
 * to the +. Sent, it is a 待機 task on the board at once (its title the
 * first line, its words kept with it), and the words go to the orchestrator
 * as the person's own message (held only while the mode is off).
 */

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { devhub } from "./client";
import { PopupOpen } from "../popups";

export function RequestButton({
  onSend,
}: {
  readonly onSend: (text: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // `Cmd+Q +` from anywhere: main has shown the screen; the composer opens.
  useEffect(() => {
    const subscribe = devhub().onOpenOrchestratorRequest;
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
    button.current?.focus();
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
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      send();
    }
  };
  return (
    <span className="orchestrator-request-wrap">
      <button
        ref={button}
        type="button"
        className="orchestrator-request-button"
        aria-label="New request to the orchestrator"
        title="New request to the orchestrator (⌘Q +)"
        aria-expanded={open}
        aria-controls="orchestrator-request-composer"
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M6 2v8M2 6h8" />
        </svg>
      </button>
      {open ? (
        <div
          id="orchestrator-request-composer"
          className="orchestrator-request-composer"
          role="dialog"
          aria-label="New request"
        >
          <PopupOpen />
          <p className="orchestrator-request-hint">
            オーケストレーターへの依頼。送ると同時にタスクとして登録され、ボードに表示されて追跡できます。
          </p>
          <div className="conversation-composer-box orchestrator-request-box">
            <textarea
              ref={field}
              className="conversation-composer-input orchestrator-request-input"
              aria-label="Request"
              placeholder="e.g. Find and fix the garbled text in the invoice CSV"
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
              ⌘Return で送信 · Esc で閉じる
            </span>
            <button
              type="button"
              className="orchestrator-request-cancel"
              onClick={close}
            >
              キャンセル
            </button>
            <button
              type="button"
              className="orchestrator-request-send"
              disabled={text.trim() === "" || sending}
              onClick={send}
            >
              送信
            </button>
          </div>
        </div>
      ) : null}
    </span>
  );
}

/**
 * A task's popover: the person's instruction about that task, in their
 * words (「このタスクはもう要らない」), to the leader — a decision of theirs
 * with no question asked, logged as one (`docs/orchestrator.md`, "An
 * instruction about a task"). The button opens a composer in place: ⌘Return
 * sends, Esc closes it (and only it: the popover stays), the keyboard back
 * on the button.
 */
export function InstructionButton({ taskId }: { readonly taskId: number }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  const [sent, setSent] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  const close = () => {
    setOpen(false);
    setFailure(undefined);
    button.current?.focus();
  };
  const send = () => {
    const words = text.trim();
    if (words === "" || sending) return;
    setSending(true);
    setFailure(undefined);
    devhub()
      .sendOrchestratorInstruction(taskId, words)
      .then(() => {
        setText("");
        setSending(false);
        setSent(true);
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
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      send();
    }
  };
  const id = `orchestrator-instruction-${String(taskId)}`;
  return (
    <div className="orchestrator-instruction">
      <button
        ref={button}
        type="button"
        className="orchestrator-popover-pin"
        aria-expanded={open}
        aria-controls={id}
        title="Tell the leader what to do about this task (your decision, logged as one)"
        onClick={() => {
          if (open) close();
          else {
            setSent(false);
            setOpen(true);
          }
        }}
      >
        Instruct…
      </button>
      {sent && !open ? (
        <span className="orchestrator-instruction-sent" role="status">
          Sent to the leader
        </span>
      ) : null}
      {open ? (
        <div id={id} className="orchestrator-instruction-composer">
          <div className="conversation-composer-box orchestrator-request-box">
            <textarea
              ref={field}
              className="conversation-composer-input orchestrator-request-input"
              aria-label={`Instruction about %${String(taskId)}`}
              placeholder="e.g. This task is no longer needed"
              rows={2}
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
              ⌘Return で送信 · Esc で閉じる
            </span>
            <button
              type="button"
              className="orchestrator-request-cancel"
              onClick={close}
            >
              キャンセル
            </button>
            <button
              type="button"
              className="orchestrator-request-send"
              disabled={text.trim() === "" || sending}
              onClick={send}
            >
              送信
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
