/**
 * The wording DevHub is about to say, before it says it.
 *
 * This sheet is up *while the agent starts behind it*, and that is the whole
 * reason it is a modal rather than one more question in the Issue wizard's
 * chain. Two waits run at once — a person reading a rendered template, and a
 * CLI drawing its first prompt — and neither is made to queue behind the other.
 * Whichever finishes second is the one the send waits on: confirming does not
 * send anything, it only lets the words go when their turn comes
 * (`main/agent/conversation/heldRecord.ts`).
 *
 * Escape cancels the message and nothing else. The agent stays running, because
 * it was started for a reason and reading its first instruction and deciding
 * against that wording is not deciding against the agent. What is cancelled is
 * recorded — the row says so — because a message that disappeared silently is
 * indistinguishable from one still waiting for a prompt that never comes.
 *
 * It is the dialog (`components/shell/Dialog`) with a field of several
 * lines and nothing of its own: Return is a newline in a message that is
 * several lines long, Cmd+Return sends, and a send that fails leaves the
 * dialog up with the message as typed.
 */

import { agentById } from "../../model/snapshotReading";
import { useCallback } from "react";
import { Dialog } from "../components/shell/Dialog";
import { unfilledIn, variablesSaid } from "../../model/agentActions";
import { agentAtPrompt } from "../../model/agentStatus";
import { beingClosed } from "../../model/close";
import { usePicker } from "./PickerContext";

export interface InjectionReviewProps {
  readonly agentId: string;
  readonly injectionId: string;
  readonly actionName: string;
  readonly text: string;
  readonly onDismiss: () => void;
}

export function InjectionReview({
  agentId,
  injectionId,
  actionName,
  text,
  onDismiss,
}: InjectionReviewProps) {
  const { state, confirmInjection, cancelInjection } = usePicker();

  /**
   * Every agent there is, or nothing while this page is still being told.
   *
   * The same distinction the rename sheet draws, and for the same reason: the
   * picker's projection can still be in flight while this mounts. "I have not been told" is not "the agent is
   * gone", and reading them as one thing would put a failure on screen for
   * every message DevHub ever queues.
   */
  const snapshot = state.status === "ready" ? state.snapshot : undefined;
  const agent = snapshot && agentById(snapshot, agentId);

  /**
   * The agent this message was for is not there to receive it.
   *
   * Shown rather than dismissed. A launch that failed, or an agent somebody
   * stopped while the sheet stood, is exactly the case where closing the sheet
   * silently would leave a person believing their message went — so the sheet
   * stays, says what happened, and offers only the way out.
   */
  const gone =
    snapshot !== undefined && (agent === undefined || beingClosed(agent))
      ? agent === undefined
        ? "そのエージェントは閉じられたため、このメッセージは送信できません。"
        : "そのエージェントはもう実行されていないため、このメッセージは送信できません。"
      : undefined;

  /** The variables with no value, which are in the message as written. */
  const unfilled = unfilledIn(text);

  /**
   * Closing is cancelling, wherever the close came from.
   *
   * Escape, the Cancel button and a click on the scrim are one act with one
   * consequence, so they are one function. A sheet where two of the three ways
   * out did different things to the queue would teach nothing that stayed true.
   */
  const cancel = useCallback(() => {
    void cancelInjection(agentId, injectionId).finally(onDismiss);
  }, [agentId, cancelInjection, injectionId, onDismiss]);

  return (
    <Dialog
      size="wide"
      title={actionName}
      question={
        agent === undefined
          ? "送信前にプロンプトを確認"
          : `${agent.name} に送信する前にプロンプトを確認`
      }
      field={{
        label: "送信するメッセージ",
        initial: text,
        multiline: true,
        required: true,
      }}
      // Why it has not gone yet, in the dialog's own voice. The agent is
      // starting behind it, so "waiting for the agent" is news rather than
      // an excuse. Once it cannot go, or did not, the dialog says that in
      // this line's place: one line either way.
      // Before it, what of the message has no value: the reason to look.
      note={`${
        unfilled.length === 0
          ? ""
          : `${variablesSaid(unfilled)} に入る値がありません。`
      }${
        agent !== undefined && agentAtPrompt(agent.drawn.status)
          ? "エージェントは準備完了です。確認するとすぐに送信します。"
          : "確認後、エージェントのプロンプトが空いたら送信します。"
      }`}
      {...(gone === undefined ? {} : { problem: gone })}
      answers={{
        default: {
          id: "send",
          label: "送信",
          ...(gone === undefined ? {} : { unavailable: gone }),
        },
      }}
      cancel={{ label: gone === undefined ? "キャンセル" : "閉じる" }}
      // A send that fails leaves the dialog up with the message as typed
      // and the refusal said in it (`Dialog`).
      onChoose={async (_id, value) => {
        await confirmInjection(agentId, injectionId, value);
        onDismiss();
      }}
      onCancel={cancel}
    />
  );
}
