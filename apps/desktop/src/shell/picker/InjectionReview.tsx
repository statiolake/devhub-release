/**
 * The wording DevHub is about to say, before it says it.
 *
 * It is up *while the agent starts behind it*, which is why it is a sheet of
 * its own rather than one more question of the Issue wizard: a person reading
 * a rendered message and a CLI drawing its first prompt wait at once, and
 * neither queues behind the other.
 *
 * Cancelling is recorded: the Agent's row says so, because a message that
 * disappeared silently is indistinguishable from one still waiting for a
 * prompt that never comes.
 */

import type { ModalShows } from "../../ipc/modals";
import { snapshotIn, agentById } from "../../ipc/snapshotReading";
import { useCallback } from "react";
import { Dialog } from "../components/shell/Dialog";
import { unfilledIn, variablesSaid } from "../../model/agentActions";
import { agentAtPrompt } from "../../model/agentStatus";
import { beingClosed } from "../../model/close";
import { usePicker } from "./PickerContext";

export interface InjectionReviewProps extends ModalShows<"injection-review"> {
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

  const snapshot = snapshotIn(state);
  const agent = agentById(snapshot, agentId);

  /**
   * The agent this message was for is not there to receive it. Said rather than
   * dismissed: a sheet that closed silently would leave a person believing
   * their message went.
   */
  const gone =
    snapshot !== undefined && (agent === undefined || beingClosed(agent))
      ? `そのエージェントは${agent === undefined ? "閉じられた" : "もう実行されていない"}ため、このメッセージは送信できません。`
      : undefined;

  /** The variables with no value, which are in the message as written. */
  const unfilled = unfilledIn(text);

  /** Closing is cancelling, wherever the close came from. */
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
      // What of the message has no value, which is the reason to look; then
      // why it has not gone yet.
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
      onChoose={async (_id, value) => {
        await confirmInjection(agentId, injectionId, value);
        onDismiss();
      }}
      onCancel={cancel}
    />
  );
}
