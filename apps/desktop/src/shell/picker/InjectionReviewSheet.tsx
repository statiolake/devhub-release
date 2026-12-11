/**
 * The wording DevHub is about to say, before it says it.
 *
 * This sheet is up *while the agent starts behind it*, and that is the whole
 * reason it is a modal rather than one more question in the Issue wizard's
 * chain. Two waits run at once — a person reading a rendered template, and a
 * CLI drawing its first prompt — and neither is made to queue behind the other.
 * Whichever finishes second is the one the send waits on: confirming does not
 * type anything, it only removes the queue's reason for refusing
 * (`main/agent/injection.ts`).
 *
 * Escape cancels the message and nothing else. The agent stays running, because
 * it was started for a reason and reading its first instruction and deciding
 * against that wording is not deciding against the agent. What is cancelled is
 * recorded — the row says so — because a message that disappeared silently is
 * indistinguishable from one still waiting for a prompt that never comes.
 *
 * It wears the picker's chrome: the same heading band, the same footer, the
 * same Escape. A person should not have to work out which kind of sheet they
 * are looking at to know what the keys do.
 */

import { useCallback, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSheetHost } from "../components/shell/sheetHost";
import { agentAtPrompt } from "../../model/domain";
import { isImeComposing } from "../accessibility/ime";
import { spokenFailure } from "../failure";
import { useInitialFocus } from "./initialFocus";
import { usePicker } from "./PickerContext";

export interface InjectionReviewSheetProps {
  readonly agentId: string;
  readonly injectionId: string;
  readonly actionName: string;
  readonly text: string;
  readonly onDismiss: () => void;
}

export function InjectionReviewSheet({
  agentId,
  injectionId,
  actionName,
  text,
  onDismiss,
}: InjectionReviewSheetProps) {
  const host = useSheetHost();
  const { state, confirmInjection, cancelInjection } = usePicker();
  const [value, setValue] = useState(text);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  /**
   * The caret at the end rather than the whole template selected: this is a
   * sentence to amend, not a name to type over.
   */
  const field = useInitialFocus<HTMLTextAreaElement>((element) => {
    element.setSelectionRange(element.value.length, element.value.length);
  });
  const composing = useRef(false);
  const headingId = useId();
  const questionId = useId();

  /**
   * Every agent there is, or nothing while this page is still being told.
   *
   * The same distinction the rename sheet draws, and for the same reason: the
   * picker's projection can still be in flight while this mounts. "I have not been told" is not "the agent is
   * gone", and reading them as one thing would put a failure on screen for
   * every message DevHub ever queues.
   */
  const agents =
    state.status === "ready"
      ? state.snapshot.workspaces.flatMap((workspace) => workspace.agents)
      : undefined;
  const agent = agents?.find((candidate) => candidate.id === agentId);

  /**
   * The agent this message was for is not there to receive it.
   *
   * Shown rather than dismissed. A launch that failed, or an agent somebody
   * stopped while the sheet stood, is exactly the case where closing the sheet
   * silently would leave a person believing their message went — so the sheet
   * stays, says what happened, and offers only the way out.
   */
  const gone =
    agents !== undefined &&
    (agent === undefined || agent.controlState.kind !== "running")
      ? agent === undefined
        ? "そのエージェントは終了したため、このメッセージは送信できません。"
        : "そのエージェントはもう実行されていないため、このメッセージは送信できません。"
      : undefined;

  const send = useCallback(async () => {
    if (busy || gone !== undefined || value.trim().length === 0) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await confirmInjection(agentId, injectionId, value);
      onDismiss();
    } catch (error: unknown) {
      setBusy(false);
      // A refusal worded for the person is said here, under the message they
      // can send again; anything else is DevHub's to report, at the root.
      const spoken = spokenFailure(error);
      if (!spoken) throw error;
      setFailure(
        spoken.detail == null
          ? spoken.summary
          : `${spoken.summary} ${spoken.detail}`,
      );
    }
  }, [agentId, busy, confirmInjection, gone, injectionId, onDismiss, value]);

  /**
   * Closing is cancelling, wherever the close came from.
   *
   * Escape, the Cancel button and a click on the scrim are one act with one
   * consequence, so they are one function. A sheet where two of the three ways
   * out did different things to the queue would teach nothing that stayed true.
   */
  const cancel = useCallback(() => {
    if (busy) return;
    void cancelInjection(agentId, injectionId).finally(onDismiss);
  }, [agentId, busy, cancelInjection, injectionId, onDismiss]);

  return createPortal(
    <div
      className="mac-scrim mac"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <section
        className="mac-sheet picker injection-review"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={questionId}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cancel();
            return;
          }
          // Command-Return sends, because Return is a newline in a message that
          // is several lines long and the template already has some.
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            if (isImeComposing(event.nativeEvent, composing.current)) return;
            event.preventDefault();
            void send();
          }
        }}
      >
        <header className="picker-header">
          <div className="picker-heading">
            <h2 className="picker-title" id={headingId}>
              {actionName}
            </h2>
            {agent ? (
              <span className="picker-step mac-caption">
                {agent.displayName}
              </span>
            ) : null}
          </div>
          <p className="picker-question mac-caption" id={questionId}>
            送信前にプロンプトを確認
          </p>
        </header>

        <div className="picker-body injection-review-body">
          <textarea
            ref={field}
            className="injection-review-field"
            aria-label="送信するメッセージ"
            spellCheck={false}
            value={value}
            disabled={busy || gone !== undefined}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onChange={(event) => {
              setValue(event.target.value);
            }}
          />
        </div>

        <footer className="picker-footer">
          {/* Why it has not gone yet, in the sheet's own voice. The agent is
              starting behind this sheet, so "waiting for the agent" is news
              rather than an excuse — and it is what makes the two waits
              visible as two. Once it cannot go, or did not, that is what the
              line says instead, as an alert: one line either way, because the
              same sentence drawn as the note and again as the alert under it
              was one thing said twice. */}
          {gone === undefined && failure === undefined ? (
            <p className="picker-note mac-caption" role="status">
              {agent !== undefined && agentAtPrompt(agent.status)
                ? "エージェントは準備完了です。確認するとすぐに送信します。"
                : "確認後、エージェントのプロンプトが空いたら送信します。"}
            </p>
          ) : (
            <p className="picker-note picker-note-failure" role="alert">
              {gone ?? failure}
            </p>
          )}
          <div className="picker-actions">
            <span />
            <div className="injection-review-buttons">
              <button
                type="button"
                className="mac-button"
                disabled={busy}
                onClick={cancel}
              >
                {gone === undefined ? "キャンセル" : "閉じる"}
              </button>
              <button
                type="button"
                className="mac-button default"
                disabled={
                  busy || gone !== undefined || value.trim().length === 0
                }
                onClick={() => {
                  void send();
                }}
              >
                {busy ? "送信中…" : "送信"}
              </button>
            </div>
          </div>
        </footer>
      </section>
    </div>,
    host,
  );
}
